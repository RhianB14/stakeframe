"""Apply one published main build from a restricted SSH command on the production host."""

import json
import os
import re
import subprocess
import sys
import tempfile
from datetime import datetime, timedelta, timezone
from pathlib import Path

ROOT = Path("/opt/stakeframe")
HISTORY = Path("/var/lib/stakeframe-deploy/history.git")
STATE = Path("/etc/stakeframe/deployment.env")
NODE = "/opt/stakeframe-tools/node/bin/node"
ORIGIN = "https://github.com/RhianB14/stakeframe.git"
SITE = "https://stakeframe.com.br"
DOCKER = ["docker", "-H", "unix:///var/run/docker.sock"]
SERVICES = ("api", "worker", "web", "operations")
TARGETS = {
    "api": "API_IMAGE",
    "worker": "WORKER_IMAGE",
    "migrate": "MIGRATE_IMAGE",
    "web-production": "WEB_IMAGE",
    "operations": "OPERATIONS_IMAGE",
}
MANUAL_PATHS = (
    ".github/", "infra/", "scripts/deployment", "scripts/recovery",
    "scripts/release/", "apps/ops/", "packages/db/migrations/",
    "packages/db/src/migrate", "Dockerfile", "compose.",
)


def require(condition, reason):
    if not condition:
        raise ValueError(reason)


def run(*args, capture=False, timeout=180):
    result = subprocess.run(
        args, cwd=ROOT, check=True, timeout=timeout,
        stdout=subprocess.PIPE if capture else None, text=capture,
    )
    return result.stdout if capture else None


def validate_manifest(manifest):
    sha = manifest["sourceSha"]
    require(isinstance(sha, str) and re.fullmatch(r"[0-9a-f]{40}", sha), "INVALID_SHA")
    tag = "candidate-" + sha + "-arm64"
    require(
        manifest["version"] == 1 and manifest["published"] is True
        and manifest["architecture"] == "arm64" and manifest["tag"] == tag,
        "INVALID_PUBLICATION",
    )
    images = manifest["images"]
    require([image["target"] for image in images] == list(TARGETS), "INVALID_TARGETS")
    pins = {}
    for image in images:
        target = image["target"]
        repository = "ghcr.io/rhianb14/stakeframe-" + target
        digest = image["digest"]
        require(
            image["repository"] == repository and image["tag"] == tag
            and re.fullmatch(r"sha256:[0-9a-f]{64}", digest),
            "INVALID_IMAGE_PIN",
        )
        pins[TARGETS[target]] = repository + "@" + digest
    return sha, pins


def render_pins(configuration, pins):
    for key, value in pins.items():
        configuration, substitutions = re.subn(
            rf"^{key}=.*$", lambda _: key + "=" + value, configuration, flags=re.MULTILINE,
        )
        require(substitutions == 1, "CONFIG_PIN_NOT_UNIQUE " + key)
    return configuration


def manual_changes(paths):
    return [path for path in paths if path.startswith(MANUAL_PATHS)]


def git(*args):
    return run("git", "--git-dir", str(HISTORY), *args, capture=True).strip()


def current_release():
    return json.loads(run("curl", "-fsS", "--max-time", "10",
                          SITE + "/api/v1/system/status", capture=True))["release"]


def compose():
    run(*DOCKER, "compose", "--env-file", str(STATE),
        "-f", "compose.production.yml", "-f", "compose.integrations.yml",
        "-f", "compose.operations.yml", "--profile", "operations",
        "up", "-d", "--no-deps", "--pull", "never", "--wait", "--wait-timeout", "180",
        *SERVICES, timeout=240)


def verify(release):
    run(NODE, "scripts/deployment-verify.mjs",
        "--env-file", str(STATE), "--endpoint", SITE,
        "--expect-version", release["version"], "--expect-commit", release["commit"],
        "--services", ",".join(SERVICES))
    for endpoint, expected in (("live", "alive"), ("ready", "ready")):
        body = json.loads(run("curl", "-fsS", "--max-time", "10",
                              SITE + "/health/" + endpoint, capture=True))
        require(body.get("status") == expected, "HEALTH_RESPONSE_INVALID " + endpoint)
    status = run("curl", "-sS", "--max-time", "10", "-o", "/dev/null",
                 "-w", "%{http_code}", SITE + "/api/v1/me", capture=True)
    require(status == "401", "ANONYMOUS_ACCESS_CHECK_FAILED")


def atomic_write(path, content):
    descriptor, name = tempfile.mkstemp(dir=path.parent)
    temporary = Path(name)
    try:
        with os.fdopen(descriptor, "wb") as handle:
            handle.write(content)
            handle.flush()
            os.fsync(handle.fileno())
        os.replace(temporary, path)
    finally:
        temporary.unlink(missing_ok=True)


def deploy(manifest):
    sha, pins = validate_manifest(manifest)
    previous = current_release()
    base = previous["commit"]
    require(re.fullmatch(r"[0-9a-f]{40}", base), "INVALID_DEPLOYED_SHA")
    if base == sha:
        verify(previous)
        return

    git("fetch", "--quiet", "--no-tags", ORIGIN, "refs/heads/main")
    require(git("rev-parse", "FETCH_HEAD") == sha, "CANDIDATE_SUPERSEDED")
    git("merge-base", "--is-ancestor", base, sha)
    paths = git("diff", "--name-only", "-z", "--no-renames", base, sha).split("\0")
    changes = manual_changes(paths)
    require(not changes, "MANUAL_PROMOTION_REQUIRED " + json.dumps(changes))
    version = json.loads(git("show", sha + ":package.json"))["version"]
    require(re.fullmatch(r"[0-9]+\.[0-9]+\.[0-9]+(?:-[0-9A-Za-z.-]+)?", version), "INVALID_VERSION")

    backup = json.loads(run(*DOCKER, "exec", "stakeframe-production-operations-1",
                           "cat", "/status/backup.json", capture=True))
    age = datetime.now(timezone.utc) - datetime.fromisoformat(backup["completedAt"])
    require(backup["state"] == "ready" and backup["retention"] is True
            and timedelta() <= age <= timedelta(hours=6), "RECENT_BACKUP_REQUIRED")

    original = STATE.read_bytes()
    configuration = render_pins(original.decode(), pins)
    with tempfile.TemporaryDirectory() as credentials:
        for reference in pins.values():
            run(*DOCKER, "--config", credentials, "pull", "--platform", "linux/arm64",
                reference, timeout=120)
            metadata = json.loads(run(*DOCKER, "image", "inspect", reference, capture=True))[0]
            require(reference in metadata["RepoDigests"] and metadata["Os"] == "linux"
                    and metadata["Architecture"] == "arm64"
                    and metadata["Config"]["Labels"]["org.opencontainers.image.revision"] == sha,
                    "IMAGE_READBACK_MISMATCH")

    with tempfile.NamedTemporaryFile(dir=STATE.parent) as candidate:
        candidate.write(configuration.encode())
        candidate.flush()
        run(NODE, "scripts/deployment-check.mjs", candidate.name, "--integrations", "--operations")

    require(STATE.read_bytes() == original, "CONFIGURATION_CHANGED")
    require(current_release() == previous, "PRODUCTION_CHANGED")
    require(git("ls-remote", ORIGIN, "refs/heads/main") == sha + "\trefs/heads/main",
            "CANDIDATE_SUPERSEDED")
    verify(previous)
    rollback = STATE.with_name("deployment.previous.auto-" + sha[:12] + "-"
                               + datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%SZ") + ".env")
    with rollback.open("xb") as handle:
        handle.write(original)
    atomic_write(STATE, configuration.encode())
    try:
        compose()
        verify({"version": version, "commit": sha})
    except Exception:
        print("DEPLOY_FAILED_RESTORING_PREVIOUS_PINS", flush=True)
        atomic_write(STATE, original)
        compose()
        verify(previous)
        print("ROLLBACK_VERIFIED", flush=True)
        raise


def main():
    import fcntl

    os.umask(0o077)
    os.environ["DOCKER_HOST"] = "unix:///var/run/docker.sock"
    raw = sys.stdin.buffer.read(8193)
    require(len(raw) <= 8192, "MANIFEST_TOO_LARGE")
    manifest = json.loads(raw)
    with open("/run/lock/stakeframe-promotion.lock", "a", encoding="utf-8") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        deploy(manifest)


if __name__ == "__main__":
    try:
        main()
    except ValueError as error:
        if not isinstance(error, json.JSONDecodeError):
            print(str(error), file=sys.stderr)
        sys.exit(1)
    except (OSError, KeyError, TypeError, subprocess.SubprocessError) as error:
        print("DEPLOYMENT_FAILED", type(error).__name__, file=sys.stderr)
        sys.exit(1)

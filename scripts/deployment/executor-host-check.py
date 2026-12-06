"""Read-only readiness checks for a prospective StakeFrame executor host."""

import json
import platform
import re
import subprocess
import sys
from concurrent.futures import ThreadPoolExecutor


def get_json(url):
    response = subprocess.run(
        ["curl", "--fail", "--silent", "--show-error", "--max-time", "8",
         "--max-filesize", "8192", url],
        capture_output=True,
        timeout=10,
        check=True,
    )
    return json.loads(response.stdout)


def stakeframe_ready():
    try:
        data = get_json("https://stakeframe.com.br/health/ready")
        return "ready" if isinstance(data, dict) and data.get("status") == "ready" else "unavailable"
    except (OSError, ValueError, subprocess.SubprocessError):
        return "unavailable"


def polymarket_region():
    try:
        data = get_json("https://polymarket.com/api/geoblock")
        if isinstance(data, dict) and type(data.get("blocked")) is bool:
            country = data.get("country")
            return {
                "status": "blocked" if data["blocked"] else "allowed",
                "country": country if isinstance(country, str) and re.fullmatch(r"[A-Z]{2}", country) else None,
            }
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return {"status": "unavailable", "country": None}


def docker_ready():
    try:
        check = subprocess.run(
            ["docker", "info", "--format", "{{.OSType}}"],
            capture_output=True,
            text=True,
            timeout=8,
            check=True,
        )
        return "ready" if check.stdout.strip() == "linux" else "unavailable"
    except (OSError, subprocess.SubprocessError):
        return "unavailable"


def main():
    with ThreadPoolExecutor(max_workers=3) as pool:
        site = pool.submit(stakeframe_ready)
        region = pool.submit(polymarket_region)
        docker = pool.submit(docker_ready)
    architecture = {"aarch64": "arm64", "x86_64": "amd64"}.get(platform.machine().lower())
    result = {
        "architecture": architecture,
        "stakeframe": site.result(),
        "docker": docker.result(),
        "polymarketRegion": region.result(),
    }
    print(json.dumps(result, indent=2))
    if not architecture or result["stakeframe"] != "ready" or result["docker"] != "ready":
        return 1
    return 0 if result["polymarketRegion"]["status"] == "allowed" else 2


if __name__ == "__main__":
    sys.exit(main())

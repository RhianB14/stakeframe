import importlib.util
import json
import tempfile
import unittest
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("deploy_main", Path(__file__).with_name("deploy-main.py"))
deploy = importlib.util.module_from_spec(spec)
spec.loader.exec_module(deploy)


class DeploymentInputs(unittest.TestCase):
    def setUp(self):
        self.sha = "a" * 40
        tag = "candidate-" + self.sha + "-arm64"
        self.manifest = {
            "version": 1, "sourceSha": self.sha, "architecture": "arm64",
            "published": True, "tag": tag,
            "images": [
                {"target": target, "tag": tag, "repository": "ghcr.io/rhianb14/stakeframe-" + target,
                 "digest": "sha256:" + "b" * 64}
                for target in deploy.TARGETS
            ],
        }

    def test_requires_all_five_approved_repositories(self):
        sha, pins = deploy.validate_manifest(self.manifest)
        self.assertEqual(sha, self.sha)
        self.assertEqual(list(pins), list(deploy.TARGETS.values()))
        self.manifest["images"][0]["repository"] = "other.example/api"
        with self.assertRaisesRegex(ValueError, "INVALID_IMAGE_PIN"):
            deploy.validate_manifest(self.manifest)

    def test_refuses_wrong_architecture(self):
        self.manifest["architecture"] = "amd64"
        with self.assertRaisesRegex(ValueError, "INVALID_PUBLICATION"):
            deploy.validate_manifest(self.manifest)

    def test_preserves_values_outside_image_pins(self):
        self.assertEqual(
            deploy.render_pins("API_IMAGE=old\nOTHER=preserved\n", {"API_IMAGE": "new"}),
            "API_IMAGE=new\nOTHER=preserved\n",
        )
        with self.assertRaisesRegex(ValueError, "CONFIG_PIN_NOT_UNIQUE"):
            deploy.render_pins("API_IMAGE=old\nAPI_IMAGE=duplicate\n", {"API_IMAGE": "new"})

    def test_blocks_database_and_infrastructure_changes(self):
        paths = ["apps/api/src/app.ts", "packages/db/migrations/0031_new.sql",
                 "compose.operations.yml", ".github/workflows/candidate-images.yml"]
        self.assertEqual(deploy.manual_changes(paths), paths[1:])

    def test_failed_compose_restores_previous_configuration(self):
        _, pins = deploy.validate_manifest(self.manifest)
        previous = {"commit": "c" * 40, "version": "1.0.0"}
        original = "".join(key + "=old\n" for key in pins)

        def git(command, *args):
            return {
                "rev-parse": self.sha, "diff": "apps/api/src/app.ts\0",
                "show": '{"version":"1.0.0"}', "ls-remote": self.sha + "\trefs/heads/main",
            }.get(command, "")

        def run(*args, **options):
            if "exec" in args:
                return json.dumps({"state": "ready", "retention": True,
                                   "completedAt": datetime.now(timezone.utc).isoformat()})
            if "inspect" in args:
                return json.dumps([{"RepoDigests": [args[-1]], "Os": "linux",
                                    "Architecture": "arm64", "Config": {"Labels": {
                                        "org.opencontainers.image.revision": self.sha,
                                    }}}])
            return ""

        with tempfile.TemporaryDirectory() as directory:
            state = Path(directory) / "deployment.env"
            state.write_bytes(original.encode())
            with (
                patch.object(deploy, "STATE", state), patch.object(deploy, "git", side_effect=git),
                patch.object(deploy, "run", side_effect=run),
                patch.object(deploy, "current_release", return_value=previous),
                patch.object(deploy, "verify") as verify,
                patch.object(deploy, "compose", side_effect=[ValueError("UNHEALTHY"), None]) as compose,
            ):
                with self.assertRaisesRegex(ValueError, "UNHEALTHY"):
                    deploy.deploy(self.manifest)
                self.assertEqual(state.read_bytes(), original.encode())
                self.assertEqual(compose.call_count, 2)
                self.assertEqual(verify.call_count, 2)
                verify.assert_called_with(previous)


if __name__ == "__main__":
    unittest.main()

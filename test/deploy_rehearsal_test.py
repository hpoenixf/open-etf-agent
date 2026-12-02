import hashlib
import importlib.util
import io
import json
from pathlib import Path
import tarfile
import tempfile
import unittest
from unittest.mock import patch

SCRIPT = Path(__file__).resolve().parents[1] / "scripts/deploy/rehearse-open-release.py"
spec = importlib.util.spec_from_file_location("rehearse_release", SCRIPT)
drill = importlib.util.module_from_spec(spec)
spec.loader.exec_module(drill)


class RehearsalTests(unittest.TestCase):
    def setUp(self):
        temporary = tempfile.TemporaryDirectory()
        self.addCleanup(temporary.cleanup)
        self.root = Path(temporary.name)
        self.previous = {"artifact": "previous", "config": "previous.json"}
        self.candidate = {"artifact": "candidate", "config": "changed.json"}

    def current(self):
        return drill.current(self.root)["active"]

    def test_digest_mismatch_before_unpack(self):
        archive = self.root / "release.tar.gz"
        archive.write_bytes(b"damaged artifact")
        expected = "0" * 64
        with self.assertRaisesRegex(drill.RehearsalError, "artifact digest mismatch"):
            drill.install(self.root, archive, "a" * 40, "b" * 40, expected, {})
        self.assertFalse((self.root / expected).exists())

    def test_digest_alone_cannot_substitute_for_an_approved_source_tree(self):
        archive = self.root / "release.tar.gz"
        lock = b"{}"
        receipt = ("commit=" + "a" * 40 + "\ntree=" + "b" * 40
                   + "\nnode=26.11.1\nplatform=linux/x64\nlock_sha256="
                   + hashlib.sha256(lock).hexdigest() + "\n").encode()
        with tarfile.open(archive, "w:gz") as package:
            for name, data in (("package-lock.json", lock), ("release.receipt", receipt)):
                member = tarfile.TarInfo(name)
                member.size = len(data)
                package.addfile(member, io.BytesIO(data))
        with self.assertRaisesRegex(drill.RehearsalError, "release receipt mismatch: tree"):
            drill.install(self.root, archive, "a" * 40, "c" * 40,
                          hashlib.sha256(archive.read_bytes()).hexdigest(),
                          {"version": "26.11.1", "platform": "linux/x64"})

    def test_fixture_config_preserves_artifact_address_and_bytes_digest(self):
        artifact = "artifact:sha256:" + "a" * 64
        checksum = "b" * 64
        host = self.root / "fixture"
        directory = host / "state" / "run-synthetic"
        output = {"mode": "fixture", "cases": [{"caseId": "T1", "status": "completed",
                  "directory": str(directory.resolve()), "receipt": {"artifactId": artifact,
                  "sha256": checksum}}]}
        with patch.object(drill.subprocess, "run") as cli:
            cli.return_value.stdout = json.dumps(output)
            config = drill.seed(host, self.root / "release", "T1", "node", {})
        self.assertEqual(config["artifactId"], artifact)
        self.assertEqual(config["report"], checksum)

    def test_failed_activation_restarts_the_previous_code_and_config(self):
        drill.switch(self.root, self.previous)
        probed = []
        def health(_host):
            selected = self.current()
            probed.append(selected)
            if selected == self.candidate:
                raise drill.ReaderStartError("candidate refused")
            return selected
        with self.assertRaisesRegex(drill.ReaderStartError, "candidate refused"):
            drill.activate(self.root, self.candidate, health)
        self.assertEqual([self.candidate, self.previous], probed)
        self.assertEqual(self.previous, self.current())

    def test_unhealthy_rollback_is_reported_separately(self):
        drill.switch(self.root, self.previous)
        def unhealthy(_host):
            raise drill.ReaderStartError("reader failed")
        with self.assertRaisesRegex(drill.RehearsalError, "rollback health check failed") as caught:
            drill.activate(self.root, self.candidate, unhealthy)
        self.assertNotIsInstance(caught.exception, drill.ReaderStartError)

    def test_cold_recovery_after_process_death_uses_the_saved_previous_binding(self):
        drill.switch(self.root, self.previous)
        probed = []
        def health(_host):
            probed.append(self.current())
            return self.current()
        drill.interrupt_activation(self.root, self.candidate, self.previous, health)
        self.assertEqual(probed, [self.previous])
        self.assertEqual(drill.current(self.root), {"active": self.previous})

    def test_failed_recovery_stays_pending_until_a_subsequent_healthy_start(self):
        drill.switch(self.root, self.candidate, pending=True, fallback=self.previous)
        with self.assertRaisesRegex(drill.RehearsalError, "rollback health check failed"):
            drill.recover(self.root, lambda _host: self.candidate)
        self.assertEqual(drill.current(self.root)["pending"]["fallback"], self.previous)
        self.assertEqual(drill.recover(self.root, lambda _host: self.current()), self.previous)
        self.assertEqual(drill.current(self.root), {"active": self.previous})

    def test_first_boot_failure_leaves_no_active_binding(self):
        with self.assertRaisesRegex(drill.RehearsalError, "identity mismatch"):
            drill.activate(self.root, self.candidate, lambda _host: self.previous)
        self.assertFalse((self.root / "current.json").exists())

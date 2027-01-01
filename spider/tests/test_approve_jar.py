"""Offline tests; these archives contain no executable plugin bytecode."""
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from approve_jar import inspect, provision, read_regular, MAX_JAR

URL = "https://example.com/fixture.jar"


def archive(*names):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as jar:
        for name in names:
            jar.writestr(name, b"not executable; metadata fixture")
    return stream.getvalue()


class ApprovalTests(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.directory = Path(self.tmp.name)
        self.data = archive("com/github/catvod/spider/Fixture.class")
        self.report = inspect(self.data)
        self.digest = hashlib.sha256(self.data).hexdigest()

    def tearDown(self):
        self.tmp.cleanup()

    def test_reviewed_candidate_and_manifest_preservation(self):
        self.assertTrue(self.report["jvm_candidate"])
        manifest = self.directory / "manifest.json"
        other = {"https://example.com/other.jar": "a" * 64}
        manifest.write_text(json.dumps(other))
        provision(self.data, self.report, self.digest, URL, self.directory)
        self.assertEqual(json.loads(manifest.read_text()), {**other, URL: self.digest})
        self.assertEqual((self.directory / (self.digest + ".jar")).read_bytes(), self.data)
        provision(self.data, self.report, self.digest, URL, self.directory)
        self.assertEqual(json.loads(manifest.read_text()), {**other, URL: self.digest})

    def test_bad_digest_no_write(self):
        with self.assertRaises(ValueError):
            provision(self.data, self.report, "b" * 64, URL, self.directory)
        self.assertFalse(list(self.directory.iterdir()))

    def test_android_or_native_is_not_plain_jvm(self):
        for extra in ("classes.dex", "lib/arm64-v8a/libfoo.so", "nested.jar"):
            data = archive("com/github/catvod/spider/Fixture.class", extra)
            report = inspect(data)
            self.assertFalse(report["jvm_candidate"])
            with self.assertRaises(ValueError):
                provision(data, report, report["sha256"], URL, self.directory)
        self.assertFalse(list(self.directory.iterdir()))

    def test_unsafe_archive_path(self):
        with self.assertRaises(ValueError):
            inspect(archive("../escaped.class"))

    def test_refuse_replacing_existing_approval(self):
        manifest = self.directory / "manifest.json"
        old = {URL: "b" * 64}
        manifest.write_text(json.dumps(old))
        with self.assertRaises(ValueError):
            provision(self.data, self.report, self.digest, URL, self.directory)
        self.assertEqual(json.loads(manifest.read_text()), old)
        self.assertFalse((self.directory / (self.digest + ".jar")).exists())

    def test_symlink_and_conflicting_artifact(self):
        artifact = self.directory / (self.digest + ".jar")
        artifact.write_bytes(b"conflicting")
        with self.assertRaises(ValueError):
            provision(self.data, self.report, self.digest, URL, self.directory)
        self.assertEqual(artifact.read_bytes(), b"conflicting")
        self.assertFalse((self.directory / "manifest.json").exists())
        symlink = self.directory / "symlink.jar"
        symlink.symlink_to(artifact)
        with self.assertRaises(OSError):
            read_regular(symlink, MAX_JAR)

    def test_invalid_url_no_write(self):
        with self.assertRaises(ValueError):
            provision(self.data, self.report, self.digest, "https://user:pass@example.com/x.jar", self.directory)
        self.assertFalse(list(self.directory.iterdir()))


if __name__ == "__main__":
    unittest.main()

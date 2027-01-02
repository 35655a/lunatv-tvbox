"""Offline tests; these archives contain no executable plugin bytecode."""
import hashlib
import io
import json
from pathlib import Path
import sys
import tempfile
import unittest
from unittest.mock import patch
import subprocess
import zipfile

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from approve_jar import inspect, provision, provision_reviewed_dex, convert_dex, read_regular, MAX_JAR

URL = "https://example.com/fixture.jar"


def archive(*names):
    stream = io.BytesIO()
    with zipfile.ZipFile(stream, "w") as jar:
        for name in names:
            jar.writestr(name, (b"dex\n035\x00" if name.endswith(".dex") else b"") + b"not executable; metadata fixture")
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

    def test_reviewed_dex_provisions_only_converted_jvm_artifact(self):
        raw = archive("classes.dex")
        raw_digest = inspect(raw)["sha256"]
        manifest = self.directory / "manifest.json"
        other = {"https://example.com/other.jar": "a" * 64}
        manifest.write_text(json.dumps(other))
        approved = provision_reviewed_dex(raw, self.data, raw_digest, self.digest,
                                          "Fixture", URL, self.directory)
        self.assertEqual(approved["original_sha256"], raw_digest)
        self.assertEqual(approved["approved_converted_sha256"], self.digest)
        self.assertEqual(json.loads(manifest.read_text()), {**other, URL: self.digest})
        self.assertEqual((self.directory / (self.digest + ".jar")).read_bytes(), self.data)
        self.assertFalse((self.directory / (raw_digest + ".jar")).exists())
        self.assertEqual(json.loads((self.directory / "original-sha256.json").read_text()),
                         {raw_digest: self.digest})

    def test_legacy_dex_receives_original_identity_on_reapproval(self):
        raw = archive("classes.dex")
        raw_digest = inspect(raw)["sha256"]
        provision(self.data, self.report, self.digest, URL, self.directory)
        self.assertFalse((self.directory / "original-sha256.json").exists())
        provision_reviewed_dex(raw, self.data, raw_digest, self.digest, "Fixture", URL, self.directory)
        self.assertEqual(json.loads((self.directory / "original-sha256.json").read_text()),
                         {raw_digest: self.digest})
        self.assertEqual(json.loads((self.directory / "manifest.json").read_text()), {URL: self.digest})
        # Conflicting original digest mapping must not replace the first review.
        other = archive("com/github/catvod/spider/Fixture.class", "other.txt")
        with self.assertRaises(ValueError):
            provision_reviewed_dex(raw, other, raw_digest, inspect(other)["sha256"],
                                  "Fixture", "https://mirror.example/fixture.jar", self.directory)
        self.assertEqual(json.loads((self.directory / "original-sha256.json").read_text()),
                         {raw_digest: self.digest})

    def test_reviewed_dex_rejects_wrong_hash_class_or_unsafe_artifact(self):
        raw = archive("classes.dex")
        raw_digest = inspect(raw)["sha256"]
        cases = [(raw, self.data, "b" * 64, self.digest, "Fixture"),
                 (raw, self.data, raw_digest, "b" * 64, "Fixture"),
                 (raw, self.data, raw_digest, self.digest, "Other")]
        for unsafe in (archive("classes.dex", "lib/arm64-v8a/libx.so"),
                       archive("classes.dex", "nested.jar"), archive("nested/classes.dex"),
                       archive("classes.dex", "Other.class"), archive("not-a-dex.txt")):
            cases.append((unsafe, self.data, inspect(unsafe)["sha256"], self.digest, "Fixture"))
        unsafe_output = archive("com/github/catvod/spider/Fixture.class", "classes.dex")
        cases.append((raw, unsafe_output, raw_digest, inspect(unsafe_output)["sha256"], "Fixture"))
        for original, converted, original_hash, converted_hash, name in cases:
            with self.assertRaises(ValueError):
                provision_reviewed_dex(original, converted, original_hash, converted_hash,
                                       name, URL, self.directory)
            self.assertFalse(list(self.directory.iterdir()))

    def test_offline_conversion_never_approves_and_refuses_overwrite(self):
        raw = archive("classes.dex")
        out = self.directory / "converted.jar"
        def fake_converter(cmd, **kwargs):
            self.assertEqual(Path(cmd[-2]).read_bytes(), raw)
            self.assertTrue(kwargs["check"])
            self.assertEqual(kwargs["timeout"], 90)
            Path(cmd[-1]).write_bytes(self.data)
        with patch("approve_jar.subprocess.run", side_effect=fake_converter) as mock:
            result = convert_dex(raw, out, "Fixture", inspect(raw)["sha256"])
            self.assertEqual(result["converted_sha256"], self.digest)
            self.assertFalse(result["approved"])
            self.assertFalse((self.directory / "manifest.json").exists())
            self.assertEqual(out.read_bytes(), self.data)
            with self.assertRaises(ValueError):
                convert_dex(raw, out, "Fixture")
            self.assertEqual(mock.call_count, 1)
            self.assertEqual(out.read_bytes(), self.data)

    def test_offline_conversion_rejects_invalid_input_before_running(self):
        out = self.directory / "converted.jar"
        with patch("approve_jar.subprocess.run") as mock:
            for bad in (archive("classes.dex", "lib/x.so"), archive("nested/classes.dex"),
                        archive("classes.dex", "nested.jar"), self.data):
                with self.assertRaises(ValueError):
                    convert_dex(bad, out, "Fixture")
            with self.assertRaises(ValueError):
                convert_dex(archive("classes.dex"), out, "Fixture", "0" * 64)
            mock.assert_not_called()
        self.assertFalse(out.exists())

    def test_offline_conversion_rejects_wrong_class_or_converter_failure(self):
        raw = archive("classes.dex")
        out = self.directory / "converted.jar"
        def fake_converter(cmd, **kwargs):
            Path(cmd[-1]).write_bytes(self.data)
        with patch("approve_jar.subprocess.run", side_effect=fake_converter):
            with self.assertRaises(ValueError):
                convert_dex(raw, out, "Wrong")
        with patch("approve_jar.subprocess.run", side_effect=subprocess.CalledProcessError(1, ["java"])):
            with self.assertRaises(ValueError):
                convert_dex(raw, out, "Fixture")
        with patch("approve_jar.subprocess.run", side_effect=subprocess.TimeoutExpired(["java"], 90)):
            with self.assertRaises(ValueError):
                convert_dex(raw, out, "Fixture")
        self.assertFalse(out.exists())

    def test_invalid_url_no_write(self):
        with self.assertRaises(ValueError):
            provision(self.data, self.report, self.digest, "https://user:pass@example.com/x.jar", self.directory)
        self.assertFalse(list(self.directory.iterdir()))


if __name__ == "__main__":
    unittest.main()

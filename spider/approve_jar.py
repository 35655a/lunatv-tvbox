#!/usr/bin/env python3
"""Offline inspection and explicit provisioning of REVIEWED JVM/converted DEX plugins.

No downloads, plugin loading or plugin execution. Optional offline conversion
uses the bundled pinned dex2jar tool; approval is a separate operation. A matching digest
confirms identity, not safety. The operator must independently review code,
dependencies, permissions and lawful content access before approval.
"""
import argparse
import fcntl
import hashlib
import io
import json
import os
from pathlib import Path, PurePosixPath
import re
import stat
import subprocess
import tempfile
from urllib.parse import urlsplit
import zipfile

MAX_JAR = 64 * 1024 * 1024
MAX_MANIFEST = 4 * 1024 * 1024
HASH = re.compile(r"[0-9a-f]{64}\Z")


def read_regular(path, limit):
    fd = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    with os.fdopen(fd, "rb") as stream:
        info = os.fstat(stream.fileno())
        if not stat.S_ISREG(info.st_mode) or info.st_size > limit:
            raise ValueError("Not a regular file or exceeds size limit")
        data = stream.read(limit + 1)
        if len(data) > limit:
            raise ValueError("File exceeds size limit")
        return data


def inspect(data):
    result = {"sha256": hashlib.sha256(data).hexdigest(), "bytes": len(data),
              "class_count": 0, "dex_count": 0, "native_count": 0,
              "spider_classes": [], "dex_entries": [], "warnings": []}
    with zipfile.ZipFile(io.BytesIO(data)) as archive:
        entries = archive.infolist()
        if len(entries) > 10000 or sum(e.file_size for e in entries) > 256 * 1024 * 1024:
            raise ValueError("Archive exceeds inspection limits")
        names = set()
        for entry in entries:
            name = entry.filename
            path = PurePosixPath(name)
            if (path.is_absolute() or ".." in path.parts or "\\" in name or
                    name in names or entry.flag_bits & 1 or stat.S_ISLNK(entry.external_attr >> 16)):
                raise ValueError("Unsafe, duplicate, symlink or encrypted archive entry")
            names.add(name)
            lower = name.lower()
            if lower.endswith(".class"):
                result["class_count"] += 1
                if re.fullmatch(r"com/github/catvod/spider/[A-Za-z0-9_$]+\.class", name):
                    result["spider_classes"].append(path.stem)
            if lower.endswith(".dex"):
                result["dex_count"] += 1
                result["dex_entries"].append(name)
                with archive.open(entry) as dex:
                    if not re.fullmatch(rb"dex\n[0-9]{3}\x00", dex.read(8)):
                        result["warnings"].append("Invalid DEX header; manual analysis required")
            if lower.endswith((".so", ".dll", ".dylib", ".jnilib")):
                result["native_count"] += 1
            if lower.endswith((".jar", ".zip", ".apk")):
                result["warnings"].append("Nested executable/archive; manual analysis required")
    result["jvm_candidate"] = bool(result["spider_classes"]) and not (
        result["dex_count"] or result["native_count"] or result["warnings"])
    result["spider_classes"] = sorted(result["spider_classes"])
    result["dex_entries"] = sorted(result["dex_entries"])
    result["warnings"] = sorted(set(result["warnings"]))
    return result


def validate_url(url):
    parsed = urlsplit(url)
    if (not url.isascii() or any(ord(c) <= 32 or ord(c) == 127 for c in url)
            or len(url) > 4096 or parsed.scheme not in ("http", "https")
            or not parsed.hostname or parsed.username is not None
            or parsed.password is not None or parsed.fragment
            or parsed.port not in (None, 80 if parsed.scheme == "http" else 443)):
        raise ValueError("Use the exact normalized original HTTP(S) JAR URL without credentials, fragment or nondefault port")


def unique_pairs(pairs):
    obj = {}
    for key, value in pairs:
        if key in obj:
            raise ValueError("Duplicate manifest key")
        obj[key] = value
    return obj


def provision(data, report, expected, url, directory, original_sha256=None):
    validate_url(url)
    if not HASH.fullmatch(expected) or expected != report["sha256"]:
        raise ValueError("Independent expected SHA-256 does not match")
    if not report["jvm_candidate"]:
        raise ValueError("Not a plain JVM Spider candidate; Android DEX/native/nested artifacts require separate compatibility review")
    if not directory.is_dir() or directory.is_symlink():
        raise ValueError("Use an existing operator-controlled approved directory")
    lock = directory / ".approve.lock"
    with os.fdopen(os.open(lock, os.O_RDWR | os.O_CREAT | os.O_NOFOLLOW | os.O_NONBLOCK, 0o600), "rb+") as guard:
        if not stat.S_ISREG(os.fstat(guard.fileno()).st_mode):
            raise ValueError("Invalid approval lock")
        fcntl.flock(guard, fcntl.LOCK_EX)
        manifest = directory / "manifest.json"
        try:
            previous = json.loads(read_regular(manifest, MAX_MANIFEST), object_pairs_hook=unique_pairs)
        except FileNotFoundError:
            previous = {}
        if (not isinstance(previous, dict) or
                any(not isinstance(v, str) or not HASH.fullmatch(v) for v in previous.values())):
            raise ValueError("Invalid existing manifest; no changes made")
        if url in previous and previous[url] != expected:
            raise ValueError("Existing approval has a different hash; refusing to replace it")
        updated = dict(previous, **{url: expected})
        # Persist the reviewed original DEX identity separately, keeping the
        # legacy URL -> converted SHA manifest compatible with older gateways.
        # A mapping is useful only while its output is also in manifest.json.
        originals_path = directory / "original-sha256.json"
        originals_data = None
        if original_sha256 is not None:
            if not HASH.fullmatch(original_sha256):
                raise ValueError("Invalid original SHA-256")
            try:
                originals = json.loads(read_regular(originals_path, MAX_MANIFEST), object_pairs_hook=unique_pairs)
            except FileNotFoundError:
                originals = {}
            if (not isinstance(originals, dict) or
                    any(not HASH.fullmatch(k) or not isinstance(v, str) or not HASH.fullmatch(v)
                        for k, v in originals.items())):
                raise ValueError("Invalid original SHA-256 index; no changes made")
            if original_sha256 in originals and originals[original_sha256] != expected:
                raise ValueError("Original already maps to a different reviewed artifact")
            if originals.get(original_sha256) != expected:
                originals[original_sha256] = expected
                originals_data = (json.dumps(originals, indent=2) + "\n").encode("utf-8")
                if len(originals_data) > MAX_MANIFEST:
                    raise ValueError("Original SHA-256 index exceeds size limit")
        encoded = (json.dumps(updated, ensure_ascii=False, indent=2) + "\n").encode("utf-8")
        if len(encoded) > MAX_MANIFEST:
            raise ValueError("Resulting manifest exceeds size limit")
        artifact = directory / (expected + ".jar")
        try:
            existing = read_regular(artifact, MAX_JAR)
        except FileNotFoundError:
            with os.fdopen(os.open(artifact, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW, 0o644), "wb") as stream:
                stream.write(data)
                stream.flush()
                os.fsync(stream.fileno())
                os.fchmod(stream.fileno(), 0o644)
        else:
            if hashlib.sha256(existing).hexdigest() != expected:
                raise ValueError("Existing artifact differs; refusing to overwrite")
        if updated != previous:
            # Publish the manifest only after the immutable artifact exists.
            with tempfile.NamedTemporaryFile(dir=directory, prefix=".manifest-", delete=False) as stream:
                stream.write(encoded)
                stream.flush()
                os.fsync(stream.fileno())
                os.fchmod(stream.fileno(), 0o644)
                temp = stream.name
            os.replace(temp, manifest)
        if originals_data is not None:
            with tempfile.NamedTemporaryFile(dir=directory, prefix=".originals-", delete=False) as stream:
                stream.write(originals_data)
                stream.flush()
                os.fsync(stream.fileno())
                os.fchmod(stream.fileno(), 0o644)
                temp = stream.name
            os.replace(temp, originals_path)


def require_dex_only(report):
    if (not report["dex_count"] or report["class_count"] or
            report["native_count"] or report["warnings"] or
            any(not re.fullmatch(r"classes(?:[2-9]|[1-9][0-9]+)?\.dex", name)
                for name in report["dex_entries"])):
        raise ValueError("Original must be a DEX-only archive with valid DEX headers and no native/nested artifacts")


def require_spider(report, spider_class):
    if (not re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*", spider_class) or
            spider_class not in report["spider_classes"] or not report["jvm_candidate"]):
        raise ValueError("Converted archive is not a plain JVM candidate containing the requested Spider class")


def convert_dex(raw, output, spider_class, expected=None):
    """Static conversion only. Run in a network-none, resource-limited helper container.

    The original is copied into a private temporary directory; the converter
    never sees /approved. No manifest changes or plugin initialization occur.
    The destination must be a new file, and cannot replace an existing artifact.
    """
    raw_report = inspect(raw)
    require_dex_only(raw_report)
    if expected is not None and (not HASH.fullmatch(expected) or raw_report["sha256"] != expected):
        raise ValueError("Independent original DEX SHA-256 does not match")
    if not re.fullmatch(r"[A-Za-z_$][A-Za-z0-9_$]*", spider_class):
        raise ValueError("Provide a simple Spider class name without csp_ prefix")
    if os.path.lexists(output):
        raise ValueError("Conversion output already exists; choose a new filename")
    with tempfile.TemporaryDirectory(prefix="lunatv-dex-") as temp:
        original = Path(temp) / "original.jar"
        converted = Path(temp) / "converted.jar"
        original.write_bytes(raw)
        try:
            subprocess.run(["java", "-Xmx512m", "-cp",
                            "/app/build/classes:/app/libs/dex2jar/*",
                            "com.github.catvod.tools.Dex2JarTool",
                            str(original), str(converted)],
                           check=True, timeout=90)
        except subprocess.TimeoutExpired as exc:
            raise ValueError("Offline DEX conversion timed out") from exc
        except subprocess.CalledProcessError as exc:
            raise ValueError(f"Offline DEX conversion failed with exit {exc.returncode}") from exc
        data = read_regular(converted, MAX_JAR)
        converted_report = inspect(data)
        require_spider(converted_report, spider_class)
        with os.fdopen(os.open(output, os.O_WRONLY | os.O_CREAT | os.O_EXCL | os.O_NOFOLLOW,
                               0o644), "wb") as stream:
            stream.write(data)
            stream.flush()
            os.fsync(stream.fileno())
            os.fchmod(stream.fileno(), 0o644)
    return {"original_sha256": raw_report["sha256"],
            "converted_sha256": converted_report["sha256"],
            "spider_class": spider_class, "converted": converted_report,
            "approved": False}


def provision_reviewed_dex(raw, converted, expected_raw, expected_converted,
                           spider_class, url, directory):
    """Operator attests the offline conversion and reviews BOTH exact artifacts.

    The manifest intentionally points only to the reviewed JVM output, not the
    original DEX. This function never converts, downloads, or executes a plugin.
    Static archive checks and SHA-256 are not a security or compatibility audit.
    """
    raw_report = inspect(raw)
    converted_report = inspect(converted)
    if not HASH.fullmatch(expected_raw) or raw_report["sha256"] != expected_raw:
        raise ValueError("Independent original DEX SHA-256 does not match")
    require_dex_only(raw_report)
    require_spider(converted_report, spider_class)
    provision(converted, converted_report, expected_converted, url, directory, raw_report["sha256"])
    return {"original_sha256": raw_report["sha256"],
            "approved_converted_sha256": converted_report["sha256"],
            "spider_class": spider_class}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("jar", type=Path, help="Locally obtained artifact; never downloads")
    modes = parser.add_mutually_exclusive_group()
    modes.add_argument("--approve-reviewed", action="store_true",
                        help="Explicit operator attestation of prior review; hash alone is NOT approval")
    modes.add_argument("--approve-reviewed-dex", action="store_true",
                       help="Explicit operator attestation of original DEX, offline conversion and converted-code review")
    modes.add_argument("--convert-dex-to", type=Path, help="Offline conversion only; write a NEW review artifact, never approve it")
    parser.add_argument("--converted-jar", type=Path, help="Independently reviewed offline conversion output")
    parser.add_argument("--expected-converted-sha256", help="Independently trusted SHA-256 of the reviewed JVM output")
    parser.add_argument("--spider-class", help="Required simple Spider class name, without csp_ prefix")
    parser.add_argument("--expected-sha256", help="Independently trusted lowercase SHA-256 of positional artifact")
    parser.add_argument("--url", help="Exact normalized original URL from subscription")
    parser.add_argument("--approved-dir", type=Path, help="Existing isolated test approval directory")
    args = parser.parse_args()
    try:
        data = read_regular(args.jar, MAX_JAR)
        report = inspect(data)
        print(json.dumps(report, indent=2))
        if args.convert_dex_to is not None:
            if not args.spider_class or any((args.converted_jar, args.expected_converted_sha256,
                                             args.url, args.approved_dir)):
                raise ValueError("Conversion requires --spider-class; approval arguments are not allowed")
            converted = convert_dex(data, args.convert_dex_to, args.spider_class, args.expected_sha256)
            print(json.dumps(converted, indent=2))
            print("Conversion only. Nothing approved or executed; review both exact files before approval.")
        elif args.approve_reviewed_dex:
            if not all((args.expected_sha256, args.expected_converted_sha256,
                        args.converted_jar, args.spider_class, args.url, args.approved_dir)):
                raise ValueError("DEX approval requires both SHA-256 values, --converted-jar, --spider-class, --url and --approved-dir")
            converted = read_regular(args.converted_jar, MAX_JAR)
            print(json.dumps({"converted": inspect(converted)}, indent=2))
            approved = provision_reviewed_dex(data, converted, args.expected_sha256,
                args.expected_converted_sha256, args.spider_class, args.url, args.approved_dir)
            print(json.dumps(approved, indent=2))
            print("Reviewed converted JVM artifact provisioned; registration and playback remain unverified.")
        elif any((args.converted_jar, args.expected_converted_sha256, args.spider_class)):
            raise ValueError("Converted-artifact options require --approve-reviewed-dex")
        elif args.approve_reviewed:
            if not all((args.expected_sha256, args.url, args.approved_dir)):
                raise ValueError("Approval requires --expected-sha256, --url and --approved-dir")
            provision(data, report, args.expected_sha256, args.url, args.approved_dir)
            print("Reviewed artifact provisioned; registration and playback remain unverified.")
        else:
            print("Inspection only. No approval or execution performed.")
    except (OSError, ValueError, zipfile.BadZipFile) as exc:
        parser.exit(1, f"Rejected: {exc}\n")


if __name__ == "__main__":
    main()

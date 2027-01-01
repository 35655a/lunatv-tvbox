#!/usr/bin/env python3
"""Offline inspection and explicit provisioning of REVIEWED JVM plugins.

No downloads, extraction, imports, or code execution. A matching digest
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
              "spider_classes": [], "warnings": []}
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
            if lower.endswith((".so", ".dll", ".dylib", ".jnilib")):
                result["native_count"] += 1
            if lower.endswith((".jar", ".zip", ".apk")):
                result["warnings"].append("Nested executable/archive; manual analysis required")
    result["jvm_candidate"] = bool(result["spider_classes"]) and not (
        result["dex_count"] or result["native_count"] or result["warnings"])
    result["spider_classes"] = sorted(result["spider_classes"])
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


def provision(data, report, expected, url, directory):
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


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("jar", type=Path, help="Locally obtained artifact; never downloads")
    parser.add_argument("--approve-reviewed", action="store_true",
                        help="Explicit operator attestation of prior review; hash alone is NOT approval")
    parser.add_argument("--expected-sha256", help="Independently trusted lowercase SHA-256")
    parser.add_argument("--url", help="Exact normalized original URL from subscription")
    parser.add_argument("--approved-dir", type=Path, help="Existing isolated test approval directory")
    args = parser.parse_args()
    try:
        data = read_regular(args.jar, MAX_JAR)
        report = inspect(data)
        print(json.dumps(report, indent=2))
        if args.approve_reviewed:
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

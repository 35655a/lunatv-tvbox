# TVBox Spider integration (preview)

Builds the JDK 21 host from the fixed upstream revision
`honey52160/mytvbox@db787fdcb2a0a131a732aa8eb6de568beef60607` (MIT).
No precompiled upstream Spider JAR or subscription is bundled. The gateway
exposes a restricted authenticated registration/search/detail/player API.
The LunaTV admin API sends parsed site data and scopes identities to the
selected subscription, preserving previously registered sites and CMS data.

The runtime executes only local operator-reviewed plugin artifacts: place
a verified JAR with its lowercase SHA-256 filename (`<digest>.jar`) and
a `manifest.json` mapping its absolute original URL to that digest in
the read-only approved directory. Never approve an arbitrary downloaded
JAR merely because it appears in a subscription. These plugins are trusted
native code; standard Docker isolation is not a complete sandbox.
Do not mount NAS data or expose its gateway port; limit network access to
the intended service destinations. Keep the gateway token distinct from
NAS or LunaTV credentials.

The overlay is intended for use with the current NAS Compose configuration,
after the gateway image is published and the approved artifacts are provisioned.
The separate GitHub Actions workflow builds and tests the gateway with a local
fixture before publishing `ghcr.io/35655a/lunatv-tvbox:spider-latest` and an
immutable `spider-<commit>` tag. NAS operators can pull this image without
compiling Java locally. It is a JVM host, not Android, and remains optional. It
does not replace Redis or create public ports. Browser playback currently
supports only direct HTTPS streams without special headers or parser flags.
No claim of support for all Android JARs, JS/Python plugins or content.

## No-Android HTTP integration (local preview)

TVBox type 4 hosted HTTP Spider endpoints can now be configured as normal
LunaTV sources without a Java gateway or additional containers. Original
endpoint query parameters are preserved; requests use the usual wd/pg,
ac/ids, or play/flag parameters with optional extend. Every request goes
through the public-address-only subscription fetcher with bounded redirect,
DNS, timeout and body-size checks. Only supported direct HTTPS playback
responses are passed on to the browser. Type 3 JS URLs are deliberately not
treated as type 4 APIs. This is a protocol adapter, not a local JS engine.
The unit tests use authored fixture metadata and mock playback responses;
there is no claim of real provider playback, or support for Android-native
JARs. Do not release this change as a fix to those JARs.

## Optional lightweight JS runtime (local preview)

The standalone Node application can load reviewed synchronous CatVod/DRPY2
ES modules with QuickJS WebAssembly (pinned 0.32.0). No Android or additional
container is required. Leave `TVBOX_JS_APPROVED_DIR` unset to keep this
engine disabled and avoid starting any JS VM.

An operator-maintained read-only directory contains `manifest.json`, with
a `sites` object keyed by `js_` followed by SHA-256 of JSON.stringify([entry,
ext]) (both resolved exactly as the subscription). Each site's fields:
`entry` (absolute HTTPS module URL), `ext` (rule string or HTTPS rule URL),
`engine` (`drpy2` or `catvod`), `modules` (exact URL -> lowercase SHA-256
of a reviewed local file named <digest>.js), `origins` (explicit HTTPS
metadata origin list), and `probeQuery` (lawful test search). A URL-shaped
ext must be in the local module manifest too. Only positive search tests
permit import; successful initialization alone is not enough. This is not
a fully automatic untrusted remote script installer.

JS uses one on-demand VM at a time, a 32 MiB guest heap cap, 8-second
execution deadline, and bounded module/text requests. Host calls allow
only reviewed local module reads and HTTPS public-IP-checked GET metadata;
no POST, filesystem, generic require, proxy streaming, or cookies.
The legacy HTML helper functions use an approved Cheerio module.
Async guest Spider functions, binary fetch, native JARs, and rules
requiring POST or special media headers are not supported by this preview.

`node scripts/check-tvbox-js.cjs` verifies actual WASM execution using
authored fixtures and no external media. The local offline diagnostic
successfully initialized the three DRPY2 rules in the user's test
subscription but real search/playback is unverified. Do not mark the
46 native Android plugins or those JS sources playable on this basis.

### VOD compatibility follow-up

Legacy DRPY2 rules also require the `joinUrl(base, relative)` host helper.
The runtime now implements this as a bounded URL-only operation, with no
network access added by this helper. The real QuickJS fixture asserts
relative URL resolution and then verifies the generated search URL.

Offline diagnostics initialized seven actual VOD rules from the user's
multi-subscription using the previously inspected alternate DRPY2 engine
(the original engine's dependency CDN was unavailable). That is not proof
of playback. Live metadata probes did not return valid search results:
upstream failures, rule initialization issues and unapproved origins
remain. No production rules were approved or installed from these probes.

### v100.1.9 runtime, bounded concurrency and HTTP query compatibility

The reference DRPY2 fixture initialized on Node 20.19.0 but the first real
HTML search hit a WASM stack overflow; the same inputs passed search,
detail, player and concurrent searches on Node 22.17.1. The Docker app now
uses the Node 22 major line in all stages. This is a runtime compatibility
fix, not a promise that every upstream script will execute.

The web search concurrently asks multiple sources for results. Instead of
rejecting every overlapping JS operation, the runtime now uses one active
QuickJS VM and a bounded FIFO (up to six waiting operations, eight-second
waiting deadline). The existing 32 MiB guest heap and per-operation
execution/network limits remain unchanged. No Android or extra service is
needed for supported JS rules. Previously, three overlapping searches on
the same reviewed rule returned two busy errors; the regression test now
requires all three fixture searches to complete.

Hosted Type 4 endpoints may supply a single `ac=list` as their default search
action; details replace it with `ac=detail` and playback removes it. Other
fixed action parameters, invalid URLs and ambiguous duplicate modes remain
rejected. A recognized source is still only a configuration candidate, not
proof that the remote provider responds or serves playable content.

For an optional reproducible **offline real-engine** integration check,
review the five files `drpy2.js`, `cheerio.min.js`, `crypto-js.js`, `gbk.js`
and `模板.js` under
[aimimang's pinned vendor/drpy revision](https://github.com/puermilk/aimimang/tree/d091b98d1cbe2e2384ad198994e9f2b5f4f182d9/vendor/drpy)
(GPL-3.0 project; see upstream notices). Provide those locally reviewed
files in a separate directory and run
`node scripts/check-tvbox-drpy2-reference.cjs /path/to/reviewed/fixture`
from a development checkout with dependencies installed. The test checks
the exact artifact hashes and uses authored HTML responses, never requests
the real sites or fetches/plays media. It exercises the reference engine's
search, detail, lazy playback-address resolution and three concurrent
searches. The third-party artifacts are not bundled with LunaTV or
installed by the test. Do not use this fixture as evidence of live provider
compatibility. Test actual authorized streams from the isolated NAS
environment before declaring them usable.


### v100.1.10: offline JAR inspection and explicit reviewed provisioning

The gateway now reports different reasons for a missing manifest, absent
exact URL, malformed digest, missing artifact, oversized artifact, and
checksum mismatch. These are different from Spider initialization failures
or a source that returns an invalid playback URL.

On the NAS, in the isolated test project (not the live deployment), run
the standard-library Python 3 helper from this repository. It never
downloads, extracts or executes a JAR. Inspection reports the actual
SHA-256, counts JVM class files, DEX files and native libraries, and lists
possible CatVod Spider classes. Archive metadata is only a *compatibility
hint*, not a security audit. It does not establish that a plugin works or
is safe; obfuscated code, hidden dependencies, and Android API references
can still prevent a plain JVM candidate from working.

```sh
python3 spider/approve_jar.py /path/to/local-reviewed.jar
```

Only after reviewing the source and dependencies, verifying authorization
for their use and the content accessed, and obtaining an **independently
trusted SHA-256**, the NAS owner or their authorized operator can provision
a plain-JVM candidate in an existing isolated approved directory:

```sh
python3 spider/approve_jar.py /path/to/local-reviewed.jar \
  --approve-reviewed \
  --expected-sha256 "$INDEPENDENT_TRUSTED_SHA256" \
  --url "$EXACT_NORMALIZED_ORIGINAL_JAR_URL" \
  --approved-dir /path/to/test-project/approved
```

The URL must match the site's resolved `jar` (or subscription `spider`)
value exactly, after stripping its TVBox `;md5;` suffix. Do not paste
credentials or private URLs into reports. Do not use the inspection
tool's freshly computed hash as the independent expected value. DEX is
excluded from the plain-JVM approval path. See the separate, explicit
reviewed conversion procedure below. Native libraries and nested
archives are excluded from both paths: an Android-only package cannot
be made compatible simply by approving it. The helper places the digest-named artifact and updates
the existing manifest without replacing any different prior approval or
unrelated entry. Keep this directory operator-controlled, read-only in
the gateway, with no concurrent manual edits during provisioning.

Re-read the subscription in the isolated application after provisioning.
To validate a reviewed source, establish that it imports correctly,
returns search results and episode details, resolves an authorized media
URL and actually plays an authorized stream. A 404 from a media origin
is not cured by approving a JAR: record whether the site was CMS, hosted
Type 4, JS or JAR, whether the playlist or segment failed, and whether a
freshly resolved URL also fails. Report sanitized status codes, not
tokens or full private URLs. Preserve the production instance and data.

A GitHub Actions test runs the offline helper tests and the existing
authored JVM fixture plus rejection cases. The helper does not ship or
approve any third-party plugin, and this release does not claim that any
specific third-party subscription is playable.

### v100.1.11: NAS approval file read compatibility

The gateway runs as non-root UID/GID 10001 by default. A NAS bind mount
can expose a file that exists but is not readable by that UID. A file
created by a Windows editor may also be UTF-16 with a BOM. Previous
versions reported several such failures as one generic read error.
The gateway now reads only regular non-symlink files, bounds bytes
while reading, supports UTF-8 (including BOM) plus BOM-marked UTF-16 LE/BE,
and differentiates permission, encoding, JSON, missing file, and digest
errors. Invalid byte sequences are rejected, not replaced.

On the **isolated test** Compose project, check the actual gateway's
container identity and mount, not the NAS root shell's access:

```sh
docker compose exec -T spider sh -c 'id; ls -ld /approved; stat -c "%a %u:%g %s %F" /approved/manifest.json; test -r /approved/manifest.json && echo readable || echo unreadable'
```

If the file is unreadable, inspect the host-side directory mounted at
`/approved` and UID/GID mapping. The mount remains read-only. With
standard rootful Docker and UID 10001 confirmed, the NAS operator can
grant only this UID read/traverse access to the isolated approval
directory and read access to the manifest and separately reviewed
artifact (on a filesystem supporting POSIX ACLs):

```sh
# APPROVED_DIR: verified host-side directory for the test gateway only
# DIGEST: independently verified lowercase SHA-256 of the reviewed JAR
sudo setfacl -m u:10001:rx "$APPROVED_DIR"
sudo setfacl -m u:10001:r-- "$APPROVED_DIR/manifest.json"
sudo setfacl -m u:10001:r-- "$APPROVED_DIR/$DIGEST.jar"
```

Do not run these blindly on a shared/production directory, on rootless
Docker with different UID mappings, or for an unreviewed artifact.
If ACLs are unavailable, use a dedicated group with narrowly scoped
read rights and a verified container supplementary group. Do not run
the gateway as root, turn off isolation, use chmod 777, or expose
the directory to everyone. The manifest must contain the exact
approved URL and digest; correct permissions and encoding alone do not
approve a new JAR. An empty object `{}` intentionally approves nothing.

The CI gateway fixture reproduces an unreadable manifest and unreadable
approved JAR using the actual non-root UID, tests BOM encodings and
malformed JSON/bytes, and verifies successful registration after restoring
fixture permissions. These are authored local fixtures, not evidence of
playback from the user's third-party subscription.


### v0.1.12: Explicit reviewed DEX conversion approval

Some TVBox JARs contain `classes.dex` rather than JVM `.class` files.
The gateway image includes a pinned dex2jar converter; conversion alone
cannot establish safety or compatibility with Android APIs, JNI or other
missing dependencies. This procedure does not require an Android service.
It does **not** automatically approve any downloaded code. Keep the existing
read-only approval mount and use a separate isolated test deployment.

1. Only obtain an artifact that you are authorized to inspect and use.
   Verify the exact normalized original URL, independently trusted original
   SHA-256, source/ownership, content-access permission and dependencies.
   Check for native libraries, nested archives, dynamic loaders and Android
   APIs. Reject unknown or unauthorized code.
2. Use the pinned gateway's `com.github.catvod.tools.Dex2JarTool` **offline**,
   in a fresh restricted, resource-limited container with no network, no
   privileges or sensitive mounts. Write the output to a new temporary file.
   Inspect the output and run dependency analysis (`jdeps`), review source
   or decompiled bytecode and permissions, and verify the exact output
   digest against the reviewed artifact independently. Neither archive
   metadata nor a hash calculated from a download is a security review.
3. After explicit operator review and authorization of both exact artifacts,
   provision the converted JAR with the helper (example class is a local
   authored fixture, not a third-party plugin):

```sh
python3 spider/approve_jar.py /path/to/reviewed-original-dex.jar \
  --approve-reviewed-dex \
  --converted-jar /path/to/reviewed-converted-jvm.jar \
  --expected-sha256 "$REVIEWED_ORIGINAL_SHA256" \
  --expected-converted-sha256 "$REVIEWED_CONVERTED_SHA256" \
  --spider-class LocalFixture \
  --url "$EXACT_NORMALIZED_ORIGINAL_JAR_URL" \
  --approved-dir /path/to/test-project/approved
```

The helper checks both hashes, basic DEX headers and archive layout, the
requested class in the converted archive, and rejects native libraries,
nested archives and conflicting approvals. It writes only the converted
JVM artifact under its SHA-256 filename, maps the original URL to that
converted digest in `manifest.json`, and preserves unrelated manifest
entries. Retain the original/converted digests and review records separately.
The converter output must be reproducible or explicitly reviewed as the exact
output being installed; never substitute an unreviewed output. The helper
never runs either file. A missing Android API, dynamically loaded code or
unavailable stream can still fail registration/search/playback after approval.
Confirm each phase with authorized test media before touching production.
For this version renumbering, pull the new image once explicitly because old
100.1.x builds cannot recognize 0.1.12 as newer.

### v0.1.13: NAS image includes the offline operator tool

The v0.1.12 source contained the helper but the gateway image did not ship
it. Starting with v0.1.13 the gateway image includes Python 3,
`/app/tools/approve_jar.py` and the pinned dex2jar toolchain. The NAS
does not need a separate Python installation, Android or a persistent
helper container. Running the tool inside the **live gateway** is not
necessary. Keep its existing read-only /approved mount unchanged.

The following commands are for the **isolated test instance only**.
Use the immutable gateway image tag from the successful Actions run,
not an assumed version tag. Use a dedicated non-root operator UID/GID
that can read the local artifacts and write the dedicated test output
and approved directories. Set these absolute paths to verified,
operator-controlled files/directories before running (no secrets, no
production data, no other NAS files). Obtain only artifacts you have
permission to inspect and use. Do not use a URL as a local pathname.

**1. Inspect and convert locally for review.** The helper never downloads
or loads plugin classes. Conversion is static, isolated, and deliberately
does not mount the approval directory.

```sh
# IMAGE: exact published gateway image
# OPERATOR_UID_GID: non-root numeric UID:GID, e.g. a dedicated NAS account
# ORIGINAL: authorized local source JAR (absolute path)
# OUTPUT_DIR: existing dedicated, writable review directory (absolute path)
# SPIDER_CLASS: precise candidate class name without csp_ prefix
docker run --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --memory 768m --cpus 1 --pids-limit 64 \
  --user "$OPERATOR_UID_GID" \
  --tmpfs /tmp:rw,nosuid,nodev,noexec,size=256m,mode=1777 \
  -v "$ORIGINAL:/input.jar:ro" -v "$OUTPUT_DIR:/out:rw" \
  --entrypoint /app/tools/approve_jar.py "$IMAGE" \
  /input.jar --convert-dex-to /out/converted.jar --spider-class "$SPIDER_CLASS"
```

The output must be a new path. Do not overwrite an earlier artifact;
choose a different filename if it already exists. Output includes
original and converted SHA-256 values, layout and class information;
these values only identify bytes and **are not independent approval**.
The runtime converter never approves its own output. If dependencies or
JAR layout are not compatible, the tool rejects the input or output.
A plain JVM JAR does not need conversion; inspect it by omitting the mode
and use `--approve-reviewed` only after review.

**2. Review the exact artifacts and explicitly approve.** Review source
or bytecode, dependencies, dynamic class loading, permissions, content
rights and Android/JNI compatibility. Obtain independently verified
hashes of the original and the reviewed conversion output. For a DEX
candidate, use the following one-shot approval command only once both
artifacts are reviewed and approved by the authorized operator. The
`APPROVED_DIR` is the existing dedicated test directory actually mounted
as /approved in the gateway, not the review output directory. It is
writable only by the helper during provisioning; the gateway remains
read-only.

```sh
docker run --network none --read-only --cap-drop ALL \
  --security-opt no-new-privileges --memory 256m --cpus 1 --pids-limit 64 \
  --user "$OPERATOR_UID_GID" \
  -v "$ORIGINAL:/input.jar:ro" \
  -v "$OUTPUT_DIR/converted.jar:/converted.jar:ro" \
  -v "$APPROVED_DIR:/approved:rw" \
  --entrypoint /app/tools/approve_jar.py "$IMAGE" \
  /input.jar --approve-reviewed-dex --converted-jar /converted.jar \
  --expected-sha256 "$REVIEWED_ORIGINAL_SHA256" \
  --expected-converted-sha256 "$REVIEWED_CONVERTED_SHA256" \
  --spider-class "$SPIDER_CLASS" --url "$EXACT_NORMALIZED_ORIGINAL_JAR_URL" \
  --approved-dir /approved
```

The approval operation refuses different existing approvals, preserves
unrelated entries, and provisions only the reviewed converted digest.
Verify the gateway UID/GID (default 10001:10001) has read/traverse access
as described in the previous sections. Re-read the subscription and
test authorized media, keeping the production instance intact. The
published image intentionally ships no third-party subscription JAR.
The authored DEX fixture exercises the **image-bundled tool** end to
end in CI; it is not evidence that real third-party sites play.


### v0.1.16：换订阅地址自动复用已审核 JAR

无需因为不同订阅或镜像 URL 重复审批相同代码。原有 `manifest.json` 格式、现有 SHA-256 命名本地 JAR 和只读 `/approved` 均保留。原始 URL 命中时直接用本地文件；未命中时站长导入接口只对公网 JAR 响应流计算 SHA-256，不保留或执行远端文件，不信任订阅自称的 MD5。相同已审核 JVM 原始字节、或已审核 DEX 原始字节与已审核转换产物的关联，自动复用本地插件。网关再次校验本地文件，并且转换产物必须仍列于 manifest。

自 v0.1.16 起，之前的 `--approve-reviewed-dex` 命令同时保存 `original-sha256.json`（原始 DEX SHA-256 → 已批准转换后 SHA-256）。**升级前已批准的 DEX** 缺少原始摘要记录，但原 URL 仍可使用；由维护者以原先独立审核过的原始文件、原转换产物、两份可信完整哈希和原 URL 重跑原 `--approve-reviewed-dex` 命令一次即可补齐索引，无需覆盖旧 JAR 或重做批准。不能仅从转换后的哈希推断原始 DEX 哈希。保留审批目录与索引的只读挂载。若新文件内容不同，仍需一次独立审核；不让订阅自动授予自身代码执行权限。自动指纹核验最多每次8个不同地址、并发2、总计30秒、每个64MiB，失败仅影响对应站点。两个镜像需要一起升级；程序代码成功不等同具体站点的搜索或播放成功。

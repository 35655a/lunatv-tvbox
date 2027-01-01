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

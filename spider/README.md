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
after the image is built and the approved artifacts are provisioned. It
does not replace Redis or create public ports. Browser playback currently
supports only direct HTTPS streams without special headers or parser flags.
No claim of support for all Android JARs, JS/Python plugins or content.

# v0.1.14: TVBox Spider search and media playback

NAS feedback on v0.1.13 was 27 imported native sites, one site returning
search results and a playback HTTP 422. The old app eagerly fetched detail
for up to six search hits per source; the eight-worker Java gateway could
become saturated. The new app keeps valid native search metadata, including
when the source omits episode URLs. Details and episodes are fetched on
selection. A metadata hit is not a verified playable episode. The existing
app search deadline still applies, and actual upstream failures can remain.

The TVBox player accepts already-resolved HTTPS media. Direct links with
ordinary User-Agent, Referer, Accept or Accept-Language metadata may use the
app's authenticated, time-limited relay for HLS, MP4/M4V/MOV or WebM. A
parse=1 response is considered only if it already contains an explicit
recognized direct media URL and no external parser is requested. The relay
checks upstream media types, HLS playlist syntax, public IPv4 DNS resolution
and pins the connection to the checked address with ordinary HTTPS TLS
verification. Each media capability is bound to the logged-in user and
source; redirects and HLS child URLs must stay on the same origin. HLS
playlist links are rewritten and standard single byte ranges are supported.
The relay does not proxy arbitrary user-provided URLs, forward secrets or
cookies, execute a web page, call a subscription-provided parser service, or
remove DRM/access restrictions. Host, Authorization, Cookie and unrecognized
headers are not accepted. Cross-origin HLS resources, opaque sniffing URLs,
external parsers and incompatible sources remain unsupported. Tickets are
in-memory; after an app restart or expiration, resolve the episode again.

The app CI runs a network-free authored-fixture test exercising 27 metadata
searches, selected detail retrieval, a header-sensitive HLS manifest and
segment, Range, rejected sensitive headers and cross-origin redirects.
This tests the integration protocol, not any real third-party video's access
or actual playback. Use only sources and media you are authorized to access.
Verify the live isolated NAS instance with the same query against individual
sources, inspect metadata/episode/HTTP stages, and report actual browser
playback separately. No gateway change is required: use the previously tested
v0.1.13 gateway and the new app image. Preserve the existing production data.

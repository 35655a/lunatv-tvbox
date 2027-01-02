"""Actual production app + Java fixture gateway + isolated Redis, CI only.
No third-party plugin or protected media; test resolution, not video playback.
"""
import base64
import http.cookiejar
import json
import os
import urllib.request
import urllib.error
import urllib.parse
import time

APP = "http://127.0.0.1:3001"
GATEWAY = "http://127.0.0.1:9978"
TOKEN = "temporary-test-token-only-000000000"
client = urllib.request.build_opener(urllib.request.HTTPCookieProcessor(http.cookiejar.CookieJar()))

def call(url, data=None, headers=None, opener=client):
    h = dict(headers or {})
    if data is not None:
        h["Content-Type"] = "application/json"
    request = urllib.request.Request(url, data=None if data is None else json.dumps(data).encode(), headers=h)
    try:
        with opener.open(request, timeout=65) as response:
            return response.status, response.read().decode()
    except urllib.error.HTTPError as exc:
        return exc.code, exc.read().decode()

def wait(url):
    for _ in range(40):
        try:
            if call(url)[0] == 200:
                return
        except OSError:
            pass
        time.sleep(1)
    raise RuntimeError("Fixture service startup failed")

def expect(url, data=None, headers=None):
    code, body = call(url, data, headers)
    assert code == 200, (url.split("?")[0], code, body[:200])
    return json.loads(body)

wait(GATEWAY + "/health")
wait(APP + "/login")
registration = [
    {"key": "s_" + format(i+1, "064x"), "api": "csp_LocalFixture",
     "name": "Local fixture " + str(i), "jarUrl": "https://example.com/fixture.jar", "ext": ""}
    for i in range(27)
]
r = expect(GATEWAY + "/api/lunatv/register", {"sites": registration}, {"Authorization": "Bearer " + TOKEN})
assert len(r["sites"]) == 27 and all(site["ready"] for site in r["sites"])
login = expect(APP + "/api/login", {"username": "fixture", "password": "fixture-only-password"})
assert login["ok"]
config = {"api_site": {
    "fixture" + str(i): {"name": site["name"], "api": "tvbox:" + site["key"]}
    for i, site in enumerate(registration)
}}
config["api_site"]["stale"] = {"name": "Stale fixture", "api": "tvbox:s_" + "f"*64}
assert expect(APP + "/api/admin/config_file", {"configFile": json.dumps(config), "autoUpdate": False})["success"]
assert len(expect(APP + "/api/search/resources")) == 28
search = expect(APP + "/api/tvbox?source=fixture0&action=search&value=fixture")
one = search["results"][0]
assert one["title"] == "Local fixture"
assert base64.urlsafe_b64decode(one["id"] + "="*(-len(one["id"])%4)).decode() == "local"
d = expect(APP + "/api/detail?" + urllib.parse.urlencode({"source": "fixture0", "id": one["id"]}))
assert d["episodes_titles"] == ["Episode 1"]
assert expect(APP + d["episodes"][0])["url"] == "https://example.com/authorized-test.mp4"
# Direct source detail and the older raw site API use the same authenticated transport.
assert expect(APP + "/api/tvbox?source=fixture0&action=detail&value=" + one["id"])["episodes"] == d["episodes"]
assert expect(APP + "/api/tvbox?site=" + registration[0]["key"] + "&action=search&value=fixture")["list"][0]["vod_id"] == "local"
assert call(APP + "/api/tvbox?source=unknown&action=search&value=fixture")[0] == 403
normal = expect(APP + "/api/search?q=fixture")
assert len(normal["results"]) == 27 and len(normal["errors"]) == 1
assert "404" in normal["errors"][0]["error"]
code, body = call(APP + "/api/search/ws?q=fixture")
assert code == 200
events = [json.loads(line[6:]) for line in body.splitlines() if line.startswith("data: ")]
assert events[-1]["totalResults"] == 27 and events[-1]["failedSources"] == 1
assert events[-1]["completedSources"] == 28
print("PASS production app login + Redis config save + real Java HTTP gateway: 27 search results, details, player URL, stream, stale source error")

"""Exercise actual non-root gateway file reads on disposable CI fixture only."""
import json
import subprocess
import urllib.request

TOKEN = 'temporary-test-token-only-000000000'
FIXTURE = '/tmp/fixture/approved/manifest.json'
CONTAINER = 'spider-fixture'
SITE = {'key':'s_'+'a'*64, 'api':'csp_LocalFixture', 'name':'Local fixture',
        'jarUrl':'https://example.com/fixture.jar', 'ext':''}


def exec_fixture(*args, data=None):
    # Fixed test-only name and paths, never run against NAS.
    return subprocess.run(['docker','exec','-i',CONTAINER,*args],
                          input=data, capture_output=True, check=True).stdout


def register(site=SITE):
    req=urllib.request.Request('http://127.0.0.1:9978/api/lunatv/register',
        headers={'Authorization':'Bearer '+TOKEN,'Content-Type':'application/json'},
        data=json.dumps({'sites':[site]}).encode())
    with urllib.request.urlopen(req,timeout=10) as response:
        return json.load(response)['sites'][0]


def write_manifest(data):
    exec_fixture('sh','-c','cat > /tmp/fixture/approved/manifest.json',data=data)


def check(expected):
    result=register()
    if expected is None:
        assert result['ready'] is True,result
    else:
        assert result['ready'] is False and expected in result['error'],result
    print(result['error'] or 'approved fixture ready')


assert exec_fixture('id','-u').strip()==b'10001', 'test must use production non-root UID'
original=exec_fixture('cat',FIXTURE)
try:
    check(None)
    exec_fixture('chmod','000',FIXTURE)
    check('审批清单无读取权限')
    exec_fixture('chmod','644',FIXTURE)
    write_manifest(b'\xef\xbb\xbf'+original)
    check(None)
    for encoding,bom in [('utf-16-le',b'\xff\xfe'),('utf-16-be',b'\xfe\xff')]:
        write_manifest(bom+original.decode('utf-8').encode(encoding))
        check(None)
    write_manifest(b'\xff\xff')
    check('审批清单编码无效')
    write_manifest(b'[]')
    check('审批清单 JSON 无效')
    write_manifest(b'{}')
    check('原始地址尚未获批准')
finally:
    exec_fixture('chmod','644',FIXTURE)
    write_manifest(original)
check(None)
# A readable manifest must not bypass access checks on the approved artifact.
digest=json.loads(original)[SITE['jarUrl']]
assert len(digest)==64 and all(c in '0123456789abcdef' for c in digest)
artifact='/tmp/fixture/approved/'+digest+'.jar'
try:
    exec_fixture('chmod','000',artifact)
    check('本地文件无读取权限')
finally:
    exec_fixture('chmod','644',artifact)
check(None)
print('PASS non-root permissions, BOM encodings, invalid encoding/JSON, unapproved URL and restored verified artifact')

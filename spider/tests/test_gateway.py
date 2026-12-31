import json,urllib.request,urllib.error,time,subprocess,os,pathlib
root=pathlib.Path.cwd()
token='temporary-test-token-only-000000000'
env={**os.environ,'TVBOX_SPIDER_TOKEN':token}
cmd=['java','-Xmx512m','--add-modules','jdk.httpserver','-Dlunatv.bind=127.0.0.1',f'-Dtvbox.home={root}',f'-Dlunatv.state={root}/fixture-state',f'-Dlunatv.approved={root}/fixture-approved','-cp','build/classes:libs/*','com.github.catvod.host.LunaGateway']
p=None if os.environ.get('GATEWAY_ALREADY_RUNNING')=='1' else subprocess.Popen(cmd,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
def call(path,body=None,auth=True):
 headers={'Authorization':'Bearer '+token} if auth else {}
 if body is not None:headers['Content-Type']='application/json'
 req=urllib.request.Request('http://127.0.0.1:9978'+path,headers=headers,data=None if body is None else json.dumps(body).encode())
 try:
  with urllib.request.urlopen(req,timeout=5) as r:return r.status,json.load(r)
 except urllib.error.HTTPError as e:return e.code,json.load(e)
try:
 for n in range(40):
  try:
   if call('/health',auth=False)[0]==200:break
  except OSError:time.sleep(.2)
 else:raise Exception('health failed')
 assert call('/api/sites',auth=False)[0]==403
 site={'key':'s_'+'a'*64,'api':'csp_LocalFixture','name':'Local fixture','jarUrl':'https://example.com/fixture.jar','ext':''}
 unauthorized={**site,'key':'s_'+'b'*64,'jarUrl':'https://example.com/unapproved.jar'}
 r=call('/api/lunatv/register',{'sites':[site,unauthorized]});print('registration',r)
 assert r[1]['sites'][0]['ready'] is True
 assert r[1]['sites'][1]['ready'] is False
 assert call('/api/spider/'+site['key']+'?do=search&key=fixture')[1]['list'][0]['vod_id']=='local'
 assert call('/api/spider/'+site['key']+'?do=detail&ids=local')[1]['list'][0]['vod_play_url']=='Episode 1$fixture-1'
 assert call('/api/spider/'+site['key']+'?do=player&flag=demo&id=fixture-1')[1]['url']=='https://example.com/authorized-test.mp4'
 assert call('/api/config/save',{'sites':[]})[0]==404
 print('PASS actual JVM plugin load, search, detail, player response, authorization and rejected unapproved JAR')
finally:
 if p is not None:
  p.terminate()
  try:p.wait(timeout=5)
  except subprocess.TimeoutExpired:p.kill()
  print(p.stdout.read()[-5000:])

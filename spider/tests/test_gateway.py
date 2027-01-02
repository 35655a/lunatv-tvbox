import json,urllib.request,urllib.error,time,subprocess,os,pathlib
root=pathlib.Path.cwd()
token='temporary-test-token-only-000000000'
env={**os.environ,'TVBOX_SPIDER_TOKEN':token}
cmd=['java','-Xmx512m','--add-modules','jdk.httpserver','-Dlunatv.bind=127.0.0.1',f'-Dtvbox.home={root}',f'-Dlunatv.state={root}/fixture-state',f'-Dlunatv.approved={root}/fixture-approved','-cp','build/classes:libs/*','com.github.catvod.host.LunaGateway']
p=None if os.environ.get('GATEWAY_ALREADY_RUNNING')=='1' else subprocess.Popen(cmd,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
def call(path,body=None,auth=True):
 headers={'Authorization':'Bearer '+token} if auth else {}
 if body is not None:headers['Content-Type']='application/json'
 req=urllib.request.Request('http://127.0.0.1:'+os.environ.get('GATEWAY_TEST_PORT','9978')+path,headers=headers,data=None if body is None else json.dumps(body).encode())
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
 assert '原始地址尚未获批准' in r[1]['sites'][1]['error']
 invalid={**unauthorized,'key':'s_'+'c'*64,'jarUrl':'file:///tmp/fixture.jar'}
 missing={**unauthorized,'key':'s_'+'d'*64,'jarUrl':'https://example.com/missing.jar'}
 mismatch={**unauthorized,'key':'s_'+'e'*64,'jarUrl':'https://example.com/mismatch.jar'}
 badhash={**unauthorized,'key':'s_'+'f'*64,'jarUrl':'https://example.com/badhash.jar'}
 if os.environ.get('GATEWAY_ALREADY_RUNNING')=='1' and os.environ.get('GATEWAY_TEST_CONVERTED_ONLY')!='1':
  results=call('/api/lunatv/register',{'sites':[invalid,missing,mismatch,badhash]})[1]['sites']
  assert all(item['ready'] is False for item in results)
  for item, fragment in zip(results,['地址格式无效','本地文件缺失','SHA-256 与清单不一致','SHA-256 格式无效']):
   assert fragment in item['error'], item
 assert call('/api/spider/'+site['key']+'?do=search&key=fixture')[1]['list'][0]['vod_id']=='local'
 if not os.environ.get('GATEWAY_TEST_CONVERTED_ONLY'):
  search='/api/spider/'+site['key']+'?do=search&key='
  assert call(search+'legacy')[1]['list'][0]['vod_id']=='old'
  assert call(search+'array')[1]['list'][0]['vod_id']=='array-id'
  assert call(search+'empty')==(502,{'error':'plugin_empty'})
  assert call(search+'dns')==(502,{'error':'plugin_dns'})
 assert call('/api/spider/'+site['key']+'?do=detail&ids=local')[1]['list'][0]['vod_play_url']=='Episode 1$fixture-1'
 assert call('/api/spider/'+site['key']+'?do=player&flag=demo&id=fixture-1')[1]['url']=='https://example.com/authorized-test.mp4'
 # Authenticate the internal fingerprint proof; it originates only from the app.
 proof=os.environ.get('GATEWAY_TEST_RAW_HASH')
 if proof:
  mirror={**site,'key':'s_'+'1'*64,'jarUrl':'https://mirror.example/fixture.jar','originalSha256':proof}
  changed={**mirror,'key':'s_'+'2'*64,'originalSha256':'9'*64}
  invalid_proof={**mirror,'key':'s_'+'3'*64,'originalSha256':'claimed-md5'}
  assert call('/api/lunatv/register',{'sites':[mirror]},auth=False)[0]==403
  answers=call('/api/lunatv/register',{'sites':[mirror,changed,invalid_proof]})[1]['sites']
  assert answers[0]['ready'] is True,answers
  assert answers[1]['ready'] is False and '未审核' in answers[1]['error'],answers
  assert answers[2]['ready'] is False and '格式无效' in answers[2]['error'],answers
  repeated={k:v for k,v in mirror.items() if k!='originalSha256'}
  assert call('/api/lunatv/register',{'sites':[repeated]})[1]['sites'][0]['ready'] is True
  assert call('/api/spider/'+mirror['key']+'?do=search&key=fixture')[1]['list'][0]['vod_id']=='local'
  print('PASS reviewed original identity reused for another URL, unknown/invalid proof rejected')
 assert call('/api/config/save',{'sites':[]})[0]==404
 print('PASS actual JVM plugin load, search, detail, player response, authorization and rejected unapproved JAR')
finally:
 if p is not None:
  p.terminate()
  try:p.wait(timeout=5)
  except subprocess.TimeoutExpired:p.kill()
  print(p.stdout.read()[-5000:])

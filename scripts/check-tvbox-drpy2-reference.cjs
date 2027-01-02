// Optional offline integration test. Bring locally reviewed, pinned third-party runtime artifacts.
// No external network or media fetch: only authored HTML fixture responses.
const fs=require('node:fs'), path=require('node:path'), {createHash}=require('node:crypto');
const {mkdtemp,writeFile}=require('node:fs/promises'),{tmpdir}=require('node:os'),assert=require('node:assert/strict');
const ts=require('typescript');
require.extensions['.ts']=(m,f)=>m._compile(ts.transpileModule(fs.readFileSync(f,'utf8'),{compilerOptions:{module:ts.ModuleKind.CommonJS,target:ts.ScriptTarget.ES2022,esModuleInterop:true}}).outputText,f);
const trans=require('../src/lib/tvbox-subscription-fetch.ts');
let calls=[];
trans.fetchTVBoxText=async (address,origins,timeout,headers)=>{
  calls.push(address);
  const u=new URL(address);assert.equal(u.origin,'https://metadata.example'); 
  if(u.pathname==='/search')return '<section><div class="card"><a data-id="vid1">Original sample</a><img src="/poster.png"><span>2027</span></div></section>';
  if(u.pathname==='/detail/vid1')return '<h1>Original sample</h1><p>Local authorized fixture</p><div class="tab">Test</div><ul class="episodes"><li><a href="https://media.example/original-test.mp4">Episode 1</a></li></ul>';
  throw Error('unexpected fixture URL '+address);
};
const {jsRegistration,jsTVBoxApi}=require('../src/lib/tvbox-js-config.ts');
const {jsTVBoxRequest,inspectJSRegistration}=require('../src/lib/tvbox-js-runtime.ts');
const fixtureDir=process.argv[2];
if(!fixtureDir) throw Error('Usage: node scripts/check-tvbox-drpy2-reference.cjs <reviewed runtime directory>');
const entry='https://fixture.example/drpy2.js',ext='https://fixture.example/rule.js';
const rule='var rule='+JSON.stringify({title:'Original sample',host:'https://metadata.example',url:'/list/fypage',searchUrl:'/search?q=**',detailUrl:'/detail/fyid',searchable:2,quickSearch:0,headers:{'User-Agent':'MOBILE_UA'},'一级':'jq:.card;a&&Text;img&&src;span&&Text;a&&data-id','搜索':'jq:.card;a&&Text;img&&src;span&&Text;a&&data-id','二级':{title:'h1&&Text',content:'p&&Text',tabs:'.tab',tab_text:'body&&Text',lists:'.episodes li',list_text:'a&&Text',list_url:'a&&href'},play_parse:true,lazy:'js:input={parse:0,jx:0,url:input}',play_json:[]});
const files={
 [entry]:'drpy2.js','assets://js/lib/cheerio.min.js':'cheerio.min.js','assets://js/lib/crypto-js.js':'crypto-js.js',
 'https://fs-im-kefu.7moor-fs1.com/ly/4d2c3f00-7d4c-11e5-af15-41bf63ae4ea0/1720319227738/%E6%A8%A1%E6%9D%BF.txt':'模板.js',
 'https://fs-im-kefu.7moor-fs1.com/ly/4d2c3f00-7d4c-11e5-af15-41bf63ae4ea0/1720319220141/gbk.txt':'gbk.js'
};
// Exact reviewed fixture revision:
 // puermilk/aimimang@d091b98d1cbe2e2384ad198994e9f2b5f4f182d9, vendor/drpy.
 // These are test inputs, not downloaded, redistributed, or installed by LunaTV.
const hashes={
 'drpy2.js':'f51d3a1802a70d4c337f843fe7c702aa5632aa27e59d5ca6b8d04698950e83f1',
 'cheerio.min.js':'b4a69e4925383dd19df67ef048639b2d7ef86f3b187e18b2471b405d9f9a19cd',
 'crypto-js.js':'e888d4276fa167121c6fca26dbc9821a8a79b66ae9b192e5a33c6a5bb2056e53',
 'gbk.js':'cf46ccf34d32ce873f021fc5e94c43a73afcb7a551004be8d6a02e94986d0696',
 '模板.js':'1da00bdcb30ab1a7875a84ee6fc82256e705330b6cc9d84144f163df68b665cb',
};
async function main(){
 const reg=jsRegistration({type:3,api:entry,ext},entry); const api=jsTVBoxApi(reg.key);
 const dir=await mkdtemp(path.join(tmpdir(),'drpy-real-test-'));
 const modules={};
 for(const [url,file] of [...Object.entries(files),[ext,null]]){
  const data=file?fs.readFileSync(path.join(fixtureDir,file)):Buffer.from(rule);
  const hash=createHash('sha256').update(data).digest('hex'); if(file) assert.equal(hash,hashes[file],'reference artifact digest mismatch: '+file); await writeFile(path.join(dir,hash+'.js'),data);modules[url]=hash;
 }
 await writeFile(path.join(dir,'manifest.json'),JSON.stringify({sites:{[reg.key]:{entry,ext,engine:'drpy2',origins:['https://metadata.example'],modules,probeQuery:'Original'}}}));process.env.TVBOX_JS_APPROVED_DIR=dir;
 console.log('INSPECT', await inspectJSRegistration(api));
 const search=await jsTVBoxRequest(api,'search','Original');console.log('SEARCH',search,'calls=',calls); assert.equal(search.list?.[0]?.vod_id,'vid1');
 const detail=await jsTVBoxRequest(api,'detail','vid1');console.log('DETAIL',detail);
 assert.equal(detail.list?.[0]?.vod_play_url,'Episode 1$https://media.example/original-test.mp4');
 const play=await jsTVBoxRequest(api,'player','https://media.example/original-test.mp4','Test');console.log('PLAYER',play);assert.equal(Number(play.parse),0);
 console.log('PASS real reference DRPY2 engine, authored metadata only');
 const results=await Promise.allSettled([jsTVBoxRequest(api,'search','Original'),jsTVBoxRequest(api,'search','Original'),jsTVBoxRequest(api,'search','Original')]);assert.ok(results.every(x=>x.status==='fulfilled'));
 console.log('PASS three overlapping DRPY2 searches');
}
main().catch(e=>{console.error(e,e.cause);process.exitCode=1});

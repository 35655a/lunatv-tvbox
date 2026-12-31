/* global test, expect, jest */
/** @jest-environment node */
import { collectSpiderRegistrations } from '../tvbox-spider-config';
import { readTVBoxConfig } from '../tvbox-import';
import { registerGatewaySites } from '../tvbox-gateway';

const config={spider:'./plugin.jar;md5;1234',sites:[
  {key:'same | name',name:'合法测试站',type:3,api:'csp_Test',ext:{option:1}},
  {key:'cms',name:'CMS',type:1,api:'https://example.com/api.php/provide/vod/'}
]};
test('selected single or multi child uses its own relative jar and scoped identity',()=>{
 const a=collectSpiderRegistrations(config,'https://a.example/folder/source.json')[0];
 const b=collectSpiderRegistrations(config,'https://b.example/folder/source.json')[0];
 expect(a.jarUrl).toBe('https://a.example/folder/plugin.jar');
 expect(a.key).toMatch(/^s_[0-9a-f]{64}$/);
 expect(a.key).not.toBe(b.key);
 expect(a.ext).toBe('{"option":1}');
 const result=readTVBoxConfig(config,'https://a.example/folder/source.json',new Map([[a.key,a.name]]),new Map(),true);
 expect(result.sources).toHaveLength(2);
 expect(result.sources[0].api).toBe('tvbox:'+a.key);
});
test('unapproved or wrong repository key never appears importable',()=>{
 const a=collectSpiderRegistrations(config,'https://a.example/config')[0];
 const b=collectSpiderRegistrations(config,'https://b.example/config')[0];
 const result=readTVBoxConfig(config,'https://a.example/config',new Map([[b.key,b.name]]),new Map([[a.key,'JAR 未获批准']]),true);
 expect(result.sources).toHaveLength(1);
 expect(result.unsupported[0].reason).toBe('JAR 未获批准');
});
test('registration permits only matching positively ready entries',async()=>{
 const oldFetch=global.fetch,oldOrigin=process.env.TVBOX_SPIDER_ORIGIN,oldToken=process.env.TVBOX_SPIDER_TOKEN;
 process.env.TVBOX_SPIDER_ORIGIN='http://gateway.example';
 process.env.TVBOX_SPIDER_TOKEN='test-only-token';
 const a=collectSpiderRegistrations(config,'https://a.example/config')[0];
 global.fetch=jest.fn(async()=>({ok:true,json:async()=>({sites:[
   {key:'unexpected',name:a.name,ready:true},{key:a.key,name:a.name,ready:false,error:'JAR 未获批准'}
 ]})}));
 try{
   const r=await registerGatewaySites([a]); expect(r.loaded.size).toBe(0);
   expect(r.reasons.get(a.key)).toBe('JAR 未获批准');
   expect(global.fetch.mock.calls[0][0].pathname).toBe('/api/lunatv/register');
   expect(global.fetch.mock.calls[0][1].headers.Authorization).toBe('Bearer test-only-token');
 }finally{global.fetch=oldFetch;if(oldOrigin===undefined)delete process.env.TVBOX_SPIDER_ORIGIN;else process.env.TVBOX_SPIDER_ORIGIN=oldOrigin;if(oldToken===undefined)delete process.env.TVBOX_SPIDER_TOKEN;else process.env.TVBOX_SPIDER_TOKEN=oldToken;}
});

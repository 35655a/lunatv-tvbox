// Network-free tests for authorized direct-media playback and search metadata.
const assert = require('node:assert/strict');
const fs = require('node:fs');
const ts = require('typescript');
const https = require('node:https');
const { EventEmitter } = require('node:events');
const { Readable } = require('node:stream');
require.extensions['.ts'] = (module, filename) => {
  const { outputText } = ts.transpileModule(fs.readFileSync(filename, 'utf8'), {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, esModuleInterop: true }
  });
  module._compile(outputText, filename);
};
const transport = require('../src/lib/tvbox-subscription-fetch.ts');
const { normalizePlayback } = require('../src/lib/tvbox-playback.ts');
const { issueTVBoxMedia, lookupMediaTicket, rewriteMediaPlaylist, relayTVBoxMedia } = require('../src/lib/tvbox-media.ts');
const { searchTVBox, getTVBoxDetail, resolveTVBoxPlayback } = require('../src/lib/tvbox-gateway.ts');
const base = 'https://media.example/authorized/sample.m3u8';

async function main() {
  const media = normalizePlayback({ url: base, parse: 0,
    header: JSON.stringify({ 'User-Agent': 'Fixture Player', Referer: 'https://media.example/' }) });
  assert.equal(media.relay, true);
  assert.deepEqual(media.headers, { 'user-agent': 'Fixture Player', referer: 'https://media.example/' });
  assert.equal(normalizePlayback({ url: base, parse: 1 }).relay, true);
  assert.equal(normalizePlayback({ url: 'https://media.example/test.mp4', parse: 0 }).relay, false);
  for (const x of [
    { url: base, header: { Cookie: 'secret' } },
    { url: base, header: { Authorization: 'secret' } },
    { url: base, header: { Host: 'private.example' } },
    { url: base, header: { Referer: 'https://user:password@media.example/' } },
    { url: base, header: { 'User-Agent': 'x\r\ny' } },
    { url: base, header: '{not json' },
    { url: base, jx: 1 }, { url: base, playUrl: 'https://parser.example/' },
    { url: 'https://media.example/watch', parse: 1 },
    { url: 'http://media.example/test.mp4' },
  ]) assert.throws(() => normalizePlayback(x));
  const cap = issueTVBoxMedia('fixture-user', 'fixture-site', media);
  assert.match(cap, /^\/api\/tvbox\/media\/[A-Za-z0-9_-]{32}\/stream\.m3u8$/);
  const token = cap.split('/')[4];
  assert.equal(lookupMediaTicket(token,'another-user'), undefined);
  assert.equal(lookupMediaTicket('fake','fixture-user'), undefined);
  const ticket = lookupMediaTicket(token,'fixture-user');
  assert.equal(ticket.source,'fixture-site');
  const url = new URL(base);
  const minted = [];
  const rewritten = rewriteMediaPlaylist('#EXTM3U\n#EXT-X-STREAM-INF:BANDWIDTH=1000\nvariant\n#EXT-X-KEY:METHOD=AES-128,URI="key.bin"\nseg.ts\n',url,(child,playlist) => {
    minted.push([child.href, playlist]); return '/fixture/' + minted.length;
  });
  assert.deepEqual(minted, [
    ['https://media.example/authorized/variant',true],
    ['https://media.example/authorized/key.bin',false],
    ['https://media.example/authorized/seg.ts',false],
  ]);
  assert.match(rewritten,/URI="\/fixture\/2"/);
  assert.throws(() => rewriteMediaPlaylist('#EXTM3U\nhttps://other.example/segment.ts',url,()=>''),/跨域/);
  assert.throws(() => rewriteMediaPlaylist('#EXTM3U\n#EXT-X-KEY:URI=key.bin\n',url,()=>''),/URI/);
  assert.throws(() => rewriteMediaPlaylist('<html>not media</html>',url,()=>''),/播放列表/);
  assert.throws(() => issueTVBoxMedia('u','s',normalizePlayback({url:'https://localhost/a.mp4',header:{'User-Agent':'x'}})),/内网/);
  console.log('PASS direct-media validation, user-bound tickets, HLS URI rewriting and rejection');

  // Mock DNS and TLS: prove the relay uses a verified IP, TLS hostname, safe
  // headers and a generated HLS child capability. There is no external traffic.
  const original = https.request;
  const requests = [];
  let responses = [{ status: 200, type:'application/vnd.apple.mpegurl', body:'#EXTM3U\n#EXTINF:1,\nsegment.ts\n#EXT-X-ENDLIST\n' },
    { status: 206, type:'video/mp2t', body:Buffer.from([1,2,3]), range:'bytes 0-2/3' }];
  transport.publicAddress = async host => { assert.equal(host,'media.example'); return '8.8.8.8'; };
  https.request = (opts, cb) => {
    requests.push(opts);
    const req = new EventEmitter();
    req.setTimeout = ()=>{};
    req.destroy = ()=>{};
    req.end = () => {
      const item = responses.shift();
      assert.ok(item, 'unexpected upstream request');
      const response = Readable.from([item.body]);
      response.statusCode = item.status;
      response.headers = { 'content-type':item.type, ...(item.location ? {location:item.location} : {}),
        ...(item.range ? {'content-range':item.range, 'content-length':'3'} : {}) };
      cb(response);
    };
    return req;
  };
  try {
    const first = await relayTVBoxMedia(ticket,null,new AbortController().signal);
    assert.equal(first.status,200);
    const manifest = await first.text();
    const segment = manifest.split('\n').find(x=>x.startsWith('/api/tvbox/media/'));
    assert.ok(segment);
    const child = lookupMediaTicket(segment.split('/')[4],'fixture-user');
    assert.equal(child.url,'https://media.example/authorized/segment.ts');
    const second = await relayTVBoxMedia(child,'bytes=0-2',new AbortController().signal);
    assert.equal(second.status,206);
    assert.equal(second.headers.get('content-range'),'bytes 0-2/3');
    assert.deepEqual([...new Uint8Array(await second.arrayBuffer())],[1,2,3]);
    assert.equal(requests[0].hostname,'8.8.8.8');
    assert.equal(requests[0].servername,'media.example');
    assert.equal(requests[0].headers['user-agent'],'Fixture Player');
    assert.equal(requests[1].headers.Range,'bytes=0-2');
    assert.equal((await relayTVBoxMedia(child,'bytes=0-2,4-5',new AbortController().signal)).status,416);
    responses = [{status:302,type:'text/plain',body:'',location:'https://other.example/escape'}];
    assert.equal((await relayTVBoxMedia(child,null,new AbortController().signal)).status,502);
    responses = [{status:200,type:'text/html',body:'<html>'}];
    assert.equal((await relayTVBoxMedia(child,null,new AbortController().signal)).status,502);
    console.log('PASS pinned HTTPS transport, HLS child relay, Range, redirect and HTML rejection');
  } finally { https.request = original; }

  // 27 independent Spider searches must not produce 6 detail calls per site.
  // No fake playable episodes: metadata remains visible, selected detail loads lazily.
  process.env.TVBOX_SPIDER_ORIGIN = 'http://gateway.example';
  process.env.TVBOX_SPIDER_TOKEN = 'fixture-token-only';
  const originalFetch = global.fetch;
  let searches=0, details=0;
  global.fetch = async url => {
    const action=url.searchParams.get('do');
    if(action==='search') searches++;
    else if(action==='detail') details++;
    return { ok:true, headers:{has:()=>false}, json:async()=>action==='player'
      ? {url:base,header:{'User-Agent':'Fixture Player'},parse:0}
      : {list:[{vod_id:'fixture-id',vod_name:'原创测试节目', ...(action==='detail' ? {vod_play_from:'test',vod_play_url:'第一集$fixture-episode'} : {})}]}
    };
  };
  try {
    const sites=Array.from({length:27},(_,i)=>({key:'fixture'+i,name:'fixture'+i,api:'tvbox:site'+i}));
    const results=await Promise.all(sites.map(site=>searchTVBox(site,'原创')));
    assert.equal(searches,27);
    assert.equal(details,0);
    assert.ok(results.every(r=>r.length===1 && r[0].episodes.length===0));
    const detail=await getTVBoxDetail(sites[0],results[0][0].id);
    assert.equal(details,1);
    assert.deepEqual(detail.episodes_titles,['第一集']);
    assert.equal((await resolveTVBoxPlayback(sites[0].api,'fixture-episode','test')).relay,true);
    console.log('PASS 27-site metadata search without detail fanout, lazy detail and playback');
  } finally { global.fetch=originalFetch; }
}
main().catch(error=>{console.error(error);process.exitCode=1});

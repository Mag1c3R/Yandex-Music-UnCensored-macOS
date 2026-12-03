'use strict';
const {test}=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const root='https://raw.githubusercontent.com/';
const own=root+'Mag1c3R/Yandex-Music-UnCensored-Data/refs/heads/main/';
const legacy=root+'Hazzz895/FckCensorData/refs/heads/main/';
const v2=root+'fcensor-data/FkCensorData/refs/heads/main/';
const synthetic='600000001000001';
const index={project:'Yandex-Music-UnCensored-Data',schemaVersion:1,version:'0.2.0',
 counts:{unique:2,overlap:1,local_synthetic:1,yandex_candidates:1,unverified:2},
 sources:[{key:'legacy',repository:'https://github.com/Hazzz895/FckCensorData',count:1},{key:'v2',repository:'https://github.com/fcensor-data/FkCensorData',count:2}],
 tracks:[{id:'42',kind:'yandex_candidate',status:'pending_review',sources:['legacy','v2']},{id:synthetic,kind:'local_synthetic',status:'pending_review',sources:['v2']}]};
const record=(id='42')=>({id,title:'Оригинальная запись',artists:'Автор',durationMs:120000,status:'verified',url:own+'tracks/'+id+'.mp3',provenance:{basis:'artist_permission',evidenceUrl:'https://example.com/rights',verifiedAt:'2020-01-01'}});
const catalog=(tracks)=>({schemaVersion:1,version:'0.2.0',count:tracks.length,tracks});
const mp3=new Uint8Array(512);mp3.set([73,68,51]);
function fixture(t, state={},options={}){
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ymuc-service-test-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 const storagePath=path.join(dir,'preferences.json');
 const requests=[];let server={
  [own+'index.json']:index,[own+'catalog.json']:catalog([record(),record(synthetic)]),
  [own+'tracks/42.mp3']:mp3,[own+'tracks/'+synthetic+'.mp3']:mp3,
  [legacy+'list.json']:{tracks:{42:legacy+'tracks/42',999:legacy+'tracks/999'}},
  [v2+'list_v2.json']:{sources:[{tracks:{43:{title:'Сторонняя запись',artists:'Другой артист'}},tracksStorages:[{urlTemplate:root.slice(8)+'fcensor-data/FkCensorData_01/refs/heads/main/tracks/%%',trackIds:[43]}]}]},
  [legacy+'README.md']:'| | [Старая запись](https://music.yandex.ru/track/999) | [Исполнитель](https://music.yandex.ru/artist/1) |',
  [v2+'README.md']:'| | [Сторонняя запись](https://music.yandex.ru/track/43) | [Исполнитель](https://music.yandex.ru/artist/1) |', ...state};
 const fetchImpl=async(url,options)=>{requests.push(url);assert.equal(options.credentials,'omit');assert.equal(options.redirect,'error');assert.equal(options.referrerPolicy,'no-referrer');
 const value=server[url];if(value instanceof Error||value===undefined)throw Error('offline');
 if(typeof value==='function')return value(url,options);
 const res=new Response(typeof value==='string'||value instanceof Uint8Array?value:JSON.stringify(value));Object.defineProperty(res,'url',{value:url});return res};
 const create=()=>require('../payload/service/index.cjs').createService({storagePath,fetchImpl,...options});
 return {server,requests,storagePath,create};
}

test('settings are normalized, persist and emit narrowly scoped change events',async t=>{
 const f=fixture(t),s=f.create();assert.deepEqual(await s.get(['enabled','themeEnabled','stageMode','stageIntensity','stageParticles','catalog']),{enabled:false,themeEnabled:true,stageMode:'cover',stageIntensity:65,stageParticles:false});
 const changed=[];let off=s.onChanged((...args)=>changed.push(args));
 await s.set({stageMode:'orbit',stageIntensity:145.6,stageParticles:true,themeEnabled:false,catalog:{bad:true},evil:'secret'});
 assert.deepEqual(await s.get(null),{enabled:false,themeEnabled:false,stageMode:'orbit',stageIntensity:100,stageParticles:true,allowExternalSources:false});
 assert.deepEqual(changed[0],[{stageMode:{oldValue:'cover',newValue:'orbit'},stageIntensity:{oldValue:65,newValue:100},stageParticles:{oldValue:false,newValue:true},themeEnabled:{oldValue:true,newValue:false}},'local']);
 off();await s.set({stageMode:'unknown'});assert.equal(changed.length,1);
 assert.deepEqual(await f.create().get(['stageMode','stageIntensity','catalog']),{stageMode:'cover',stageIntensity:100});
 assert.ok(!fs.readFileSync(f.storagePath,'utf8').includes('evil'));
});
test('only verified own recordings enter playable ID, search, and audio routes',async t=>{
 const f=fixture(t),s=f.create();assert.equal((await s.sendMessage({type:'status'})).enabled,false);assert.equal(f.requests.length,0);
 const changes=[];s.onChanged(change=>changes.push(change));
 const status=await s.sendMessage({type:'toggle',enabled:true});assert.equal(status.ok,true);
 assert.deepEqual(status.ids,['42',synthetic]);assert.equal(status.ownState,'ready');assert.equal(status.count,2);assert.equal(status.restored,1);assert.equal(status.ownIndexCount,2);assert.ok(status.indexedCount>33);
 assert.ok(changes.some(x=>x.catalog));assert.equal(typeof changes.find(x=>x.catalog).catalog.newValue,'number');
 const res=await s.sendMessage({type:'search',query:'Оригинальная'});assert.equal(res.total,2);assert.ok(res.results.every(x=>!Object.hasOwn(x,'url')&&!Object.hasOwn(x,'provenance')));
 assert.equal((await s.sendMessage({type:'search',query:'Сторонняя'})).total,0);
 assert.equal((await s.sendMessage({type:'audio',id:'999'})).ok,false);
 assert.equal((await s.sendMessage({type:'audio',id:'43'})).ok,false);
 const audio=await s.sendMessage({type:'audio',id:'42'});assert.equal(audio.ok,true);assert.equal(audio.mime,'audio/mpeg');assert.deepEqual(Buffer.from(audio.base64,'base64'),Buffer.from(mp3));
 assert.equal(f.requests.filter(x=>x.includes('/tracks/')).length,1);
 assert.equal((await s.sendMessage({type:'audio',id:'42',url:'https://evil.example'})).ok,false);
 assert.equal((await s.sendMessage({type:'audio',id:'https://evil.example'})).ok,false);
 assert.equal((await s.sendMessage({type:'fetch',url:'https://evil.example'})).ok,false);
 assert.equal((await s.sendMessage({type:'toggle',enabled:false})).enabled,false);
 assert.deepEqual((await s.sendMessage({type:'catalog'})).ids,[]);
 assert.equal((await s.sendMessage({type:'audio',id:'42'})).ok,false);
});
test('failed refresh retains last approved entries on restart; successful empty catalog removes them',async t=>{
 const f=fixture(t);const s=f.create();await s.sendMessage({type:'toggle',enabled:true});
 f.server[own+'index.json']=undefined;f.server[own+'catalog.json']={invalid:true};
 const r=f.create();const cached=await r.sendMessage({type:'refresh'});assert.equal(cached.ownState,'cached');assert.equal(cached.count,2);assert.equal(cached.ownAudioCount,2);
 f.server[own+'index.json']=index;f.server[own+'catalog.json']=catalog([]);
 const next=await r.sendMessage({type:'refresh'});assert.equal(next.ownState,'ready');assert.deepEqual(next.ids,[]);assert.ok(next.indexedCount>=33);
 assert.equal((await r.sendMessage({type:'audio',id:'42'})).ok,false);
});
test('invalid unverified project data and missing own audio do not fall back to external audio',async t=>{
 const f=fixture(t);const s=f.create();await s.sendMessage({type:'toggle',enabled:true});
 f.server[own+'tracks/42.mp3']=undefined;
 assert.equal((await s.sendMessage({type:'audio',id:'42'})).ok,false);
 assert.ok(!f.requests.includes(legacy+'tracks/42'));
 f.server[own+'catalog.json']=catalog([{...record(),provenance:{basis:'not_verified',evidenceUrl:'https://example.com/rights',verifiedAt:'2020-01-01'}}]);
 const second=f.create();const cached=await second.sendMessage({type:'refresh'});assert.equal(cached.ownState,'partial');assert.equal(cached.count,2);
});
test('safe fetch rejects redirects, oversized and non-audio content, and duplicate concurrent downloads are coalesced',async t=>{
 const f=fixture(t);const s=f.create();await s.sendMessage({type:'toggle',enabled:true});
 const audioURL=own+'tracks/42.mp3';
 f.server[audioURL]=()=>Object.defineProperty(new Response(mp3),'url',{value:'https://evil.example/42'});
 assert.equal((await s.sendMessage({type:'audio',id:'42'})).ok,false);
 f.server[audioURL]=()=>Object.defineProperty(new Response(mp3,{headers:{'content-length':24*1024*1024+1}}),'url',{value:audioURL});
 assert.equal((await s.sendMessage({type:'audio',id:'42'})).ok,false);
 f.server[audioURL]='<html>'+('foo'.repeat(100));assert.equal((await s.sendMessage({type:'audio',id:'42'})).ok,false);
 let release;f.server[audioURL]=()=>new Promise(resolve=>{release=()=>resolve(Object.defineProperty(new Response(mp3),'url',{value:audioURL}))});
 const count=f.requests.length;const p=s.sendMessage({type:'audio',id:'42'}),q=s.sendMessage({type:'audio',id:'42'});await new Promise(r=>setImmediate(r));release();
 assert.ok((await p).ok);assert.ok((await q).ok);assert.equal(f.requests.length-count,1);
});
test('disabling during in-flight audio prevents a successful response',async t=>{
 const f=fixture(t);const s=f.create();await s.sendMessage({type:'toggle',enabled:true});
 const url=own+'tracks/42.mp3';let release;f.server[url]=()=>new Promise(resolve=>{release=()=>resolve(Object.defineProperty(new Response(mp3),'url',{value:url}))});
 const p=s.sendMessage({type:'audio',id:'42'});await new Promise(r=>setImmediate(r));await s.sendMessage({type:'toggle',enabled:false});release();assert.equal((await p).ok,false);
});
test('IPC handles only fixed channels and revalidates recipient before emitting changes',async t=>{
 const f=fixture(t),handlers=new Map(),sent=[];let active=true;
 const fakeSender={isDestroyed:()=>false,send:(...a)=>sent.push(a)};fakeSender.mainFrame={};
 const event={sender:fakeSender,senderFrame:fakeSender.mainFrame};
 const electron={ipcMain:{handle:(name,fn)=>handlers.set(name,fn)},app:{getPath:()=>path.dirname(f.storagePath)}};
 const validate=e=>active&&e.sender===fakeSender&&e.senderFrame===fakeSender.mainFrame;
 const registered=require('../payload/service/index.cjs').register(electron,validate,{storagePath:f.storagePath,fetchImpl:async()=>{throw Error('offline')}});
 assert.deepEqual([...handlers.keys()].sort(),['ymuc:get','ymuc:message','ymuc:set']);
 const spoof={sender:{},senderFrame:{}};await assert.rejects(handlers.get('ymuc:get')(spoof,['enabled']));
 assert.deepEqual(await handlers.get('ymuc:get')(event,['enabled']),{enabled:false});
 await handlers.get('ymuc:set')(event,{stageParticles:true});assert.equal(sent[0][0],'ymuc:changed');assert.equal(sent[0][1].stageParticles.newValue,true);
 active=false;await registered.set({stageParticles:false});assert.equal(sent.length,1);
 await assert.rejects(handlers.get('ymuc:message')(event,{type:'status'}));
});
test('external audio requires explicit persistent opt-in and verified audio remains first',async t=>{
 const f=fixture(t),s=f.create();await s.sendMessage({type:'toggle',enabled:true});
 assert.equal((await s.get('allowExternalSources')).allowExternalSources,false);
 const changes=[];s.onChanged(change=>changes.push(change));
 assert.equal((await s.sendMessage({type:'audio',id:'999'})).ok,false);
 f.server[legacy+'tracks/42']=mp3;f.server[legacy+'tracks/999']=mp3;
 await s.set({allowExternalSources:true});
 const status=await s.sendMessage({type:'catalog'});assert.equal(status.externalAllowed,true);assert.ok(status.externalCount>33);assert.ok(status.externalPlayableCount>=33);
 assert.ok(status.ids.includes('999'));assert.ok(changes.some(x=>x.catalog));
 assert.equal((await s.sendMessage({type:'search',query:'999'})).results[0].source,'external');
 assert.equal((await s.sendMessage({type:'search',query:'42'})).results[0].source,'verified');
 assert.equal((await s.sendMessage({type:'audio',id:'42'})).ok,true);assert.ok(!f.requests.includes(legacy+'tracks/42'));
 f.server[own+'tracks/42.mp3']=undefined;
 assert.equal((await s.sendMessage({type:'audio',id:'42'})).ok,true);assert.ok(f.requests.includes(legacy+'tracks/42'));
 assert.equal((await s.sendMessage({type:'audio',id:'999'})).ok,true);
 assert.equal((await f.create().get('allowExternalSources')).allowExternalSources,true);
 await s.set({allowExternalSources:false});assert.equal((await s.sendMessage({type:'audio',id:'999'})).ok,false);
 assert.equal((await s.sendMessage({type:'audio',id:'42'})).ok,false);
});
test('service remains CommonJS when embedded inside a host whose package type is module',async t=>{
 const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ymuc-service-esm-host-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
 fs.writeFileSync(path.join(dir,'package.json'),'{"type":"module"}');
 const dest=path.join(dir,'ymuc','service');fs.mkdirSync(path.dirname(dest),{recursive:true});
 fs.cpSync(path.join(__dirname,'..','payload','service'),dest,{recursive:true});
 const s=require(path.join(dest,'index.cjs')).createService({storagePath:path.join(dir,'settings.json')});
 assert.equal((await s.get('enabled')).enabled,false);
});
test('current v2 partition URL does not discard the exact-ID legacy fallback',async t=>{
 const shard=root+'fcensor-data/FkCensorData_18/refs/heads/main/tracks/';const f=fixture(t,{
 [own+'catalog.json']:catalog([]),[v2+'list_v2.json']:{sources:[{tracks:{42:{title:'Тест',artists:[{name:'Автор'}]}},tracksStorages:[{urlTemplate:shard.slice(8)+'%%',trackIds:[42]}]}]},[legacy+'tracks/42']:mp3});
 const s=f.create();await s.set({allowExternalSources:true});const status=await s.sendMessage({type:'toggle',enabled:true});assert.ok(status.ids.includes('42'));
 assert.equal((await s.sendMessage({type:'audio',id:'42'})).ok,true);
 assert.deepEqual(f.requests.filter(x=>x.endsWith('/tracks/42')),[shard+'42',legacy+'tracks/42']);
});
test('source and audio diagnostics distinguish missing data, HTTP failures, and cache without leaking URLs',async t=>{
 const f=fixture(t,{'https://raw.githubusercontent.com/Hazzz895/FckCensorData/refs/heads/main/README.md':undefined});
 const url=own+'tracks/42.mp3';f.server[url]=()=>Object.defineProperty(new Response('not found',{status:404}),'url',{value:url});
 const s=f.create();const status=await s.sendMessage({type:'toggle',enabled:true});assert.equal(status.networkMode,'node');assert.equal(status.sourceStatus.ownCatalog.state,'fresh');assert.equal(status.sourceStatus.ownCatalog.count,2);assert.equal(status.sourceStatus.legacyNames.state,'failed');assert.equal(status.sourceStatus.legacyNames.code,'network');assert.equal(status.candidateCount,2);assert.equal(status.verifiedCount,2);
 const audio=await s.sendMessage({type:'audio',id:'42'});assert.equal(audio.code,'http-404');const next=await s.sendMessage({type:'status'});assert.equal(next.lastAudio.state,'failed');assert.equal(next.lastAudio.code,'http-404');assert.ok(!JSON.stringify(next.sourceStatus).includes('https://'));assert.ok(!JSON.stringify(next.lastAudio).includes('https://'));
 f.server[own+'catalog.json']=undefined;const cached=await f.create().sendMessage({type:'refresh'});assert.equal(cached.sourceStatus.ownCatalog.state,'cached');assert.equal(cached.sourceStatus.ownCatalog.count,2);assert.equal(cached.sourceStatus.ownCatalog.code,'network');
});
test('valid empty external list removes revoked cached entries instead of retaining them',async t=>{
 const f=fixture(t);const s=f.create();await s.set({allowExternalSources:true});assert.ok((await s.sendMessage({type:'toggle',enabled:true})).ids.includes('999'));
 f.server[legacy+'list.json']={tracks:{}};const status=await s.sendMessage({type:'refresh'});assert.equal(status.ids.includes('999'),false);assert.equal(status.sourceStatus.legacy.state,'fresh');assert.equal(status.sourceStatus.legacy.count,0);
});
test('known audio request does not wait behind a stalled catalogue refresh',async t=>{
 const f=fixture(t);const s=f.create();await s.sendMessage({type:'toggle',enabled:true});let release;f.server[own+'index.json']=()=>new Promise(resolve=>{release=()=>resolve(Object.defineProperty(new Response(JSON.stringify(index)),'url',{value:own+'index.json'}))});
 const refreshing=s.sendMessage({type:'refresh'});await new Promise(r=>setImmediate(r));
 let timer;try{const result=await Promise.race([s.sendMessage({type:'audio',id:'42'}),new Promise(resolve=>timer=setTimeout(()=>resolve({ok:false,timeout:true}),100))]);assert.equal(result.ok,true)}finally{clearTimeout(timer);release();await refreshing}
});
test('documented Electron transport rejects mismatched URLs, explicit redirects and 3xx without following',async()=>{
 const {electronTransport}=require('../payload/service/index.cjs');const url=own+'catalog.json';let mode='ok',calls=0;
 const {fetchImpl}=electronTransport({session:{fromPartition:()=>({fetch:async()=>{calls++;
   if(mode==='error')throw Error('Attempted to redirect, but redirect policy was error');
   const r=new Response('example',{status:mode==='3xx'?302:200});
   if(mode==='mismatch')Object.defineProperty(r,'url',{value:'https://example.invalid/other'});
   if(mode==='flag')Object.defineProperty(r,'redirected',{value:true});
   return r;
 }})}});
 for(const item of ['mismatch','flag','3xx','error']){mode=item;await assert.rejects(fetchImpl(url,{}),e=>e.code==='redirect')}
 mode='ok';assert.equal((await fetchImpl(url,{})).status,200);
 await assert.rejects(fetchImpl('https://evil.example/playlist',{}),e=>e.code==='invalid-request');assert.equal(calls,5);
});
test('native transport sanitizes proxy/DNS/TLS/offline/connection/blocked errors and abort wins',async()=>{
 const {electronTransport}=require('../payload/service/index.cjs');const url=own+'catalog.json';let mode='error',failure='',calls=0;
 const {fetchImpl}=electronTransport({session:{fromPartition:()=>({fetch:async(_url,{signal})=>{calls++;if(mode==='error')throw Error('net::'+failure+' https://example.invalid/private');return new Promise((resolve,reject)=>signal.addEventListener('abort',()=>reject(Error('net::ERR_ABORTED')),{once:true}))}})}});
 for(const [message,code] of [['ERR_PROXY_CONNECTION_FAILED','proxy'],['ERR_NAME_NOT_RESOLVED','dns'],['ERR_CERT_AUTHORITY_INVALID','tls'],['ERR_INTERNET_DISCONNECTED','offline'],['ERR_CONNECTION_RESET','connection'],['ERR_BLOCKED_BY_CLIENT','blocked']]){
   failure=message;await assert.rejects(fetchImpl(url,{}),e=>e.code===code&&!e.message.includes('https:'));
 }
 mode='wait';const ac=new AbortController(),pending=fetchImpl(url,{signal:ac.signal});ac.abort();await assert.rejects(pending,e=>e.code==='timeout');
 await assert.rejects(fetchImpl(url,{signal:ac.signal}),e=>e.code==='timeout');assert.equal(calls,7);
});
test('missing private session fetch does not silently use Node/default-session network stack',async()=>{
 const {electronTransport}=require('../payload/service/index.cjs');const url=own+'catalog.json';let called=0;
 for(const session of [{fromPartition:()=>({})},{fromPartition:()=>({fetch(){called++},isPersistent:()=>true})},{}]){
   await assert.rejects(electronTransport({session,net:{fetch(){called++},request(){called++}}}).fetchImpl(url,{}),e=>e.code==='transport');
 }
 assert.equal(called,0);
});
test('unsafe numeric IDs cannot be rounded into another exact-ID catalogue candidate',()=>{
 const C=require('../payload/service/core.js');const template='raw.githubusercontent.com/fcensor-data/FkCensorData_18/refs/heads/main/tracks/%%';
 const map=C.v2Catalog({sources:[{tracksStorages:[{urlTemplate:template,trackIds:[9007199254740992,'9007199254740993',42]}]}]});
 assert.ok(!map.has('9007199254740992'));assert.equal(map.get('9007199254740993').id,'9007199254740993');assert.ok(map.has('42'));
});
test('cached own source diagnostics are not mislabeled fresh on restart',async t=>{
 const f=fixture(t),s=f.create();assert.equal((await s.sendMessage({type:'toggle',enabled:true})).ownState,'ready');
 const before=f.requests.length;const resumed=await f.create().sendMessage({type:'status'});assert.equal(resumed.ownState,'cached');assert.equal(resumed.sourceStatus.ownCatalog.state,'cached');assert.equal(f.requests.length,before);
});
test('direct install defaults to enabled without external audio consent and preserves an explicit saved off preference',async t=>{
 const f=fixture(t),{createService}=require('../payload/service/index.cjs');
 const make=()=>createService({storagePath:f.storagePath,defaultEnabled:true,fetchImpl:async()=>{throw Error('offline')}});
 const fresh=make();assert.deepEqual(await fresh.get(['enabled','allowExternalSources']),{enabled:true,allowExternalSources:false});
 const status=await fresh.sendMessage({type:'status'});assert.equal(status.enabled,true);assert.equal(status.externalAllowed,false);assert.deepEqual(status.ids,[]);
 await fresh.sendMessage({type:'toggle',enabled:false});
 assert.deepEqual(await make().get(['enabled','allowExternalSources']),{enabled:false,allowExternalSources:false});
});
test('empty own catalogue with pending metadata reports no eligible audio instead of claiming active playback',async t=>{
 const f=fixture(t,{[own+'catalog.json']:catalog([])}),s=f.create();
 const noConsent=await s.sendMessage({type:'toggle',enabled:true});
 assert.equal(noConsent.availabilityCode,'external-disabled');assert.match(noConsent.availabilityText,/нет доступных аудиозаписей.*внешние источники выключены/i);
 assert.equal(noConsent.ownIndexCount,2);assert.equal(noConsent.verifiedCount,0);assert.deepEqual(noConsent.ids,[]);
 assert.equal((await s.sendMessage({type:'audio',id:'43'})).code,'external-disabled');
 assert.equal(f.requests.filter(url=>url.includes('/tracks/')).length,0);
 await s.set({allowExternalSources:true});
 const consent=await s.sendMessage({type:'status'});assert.equal(consent.availabilityCode,'candidates');assert.ok(consent.ids.includes('43'));assert.match(consent.availabilityText,/не гарантировано/);
});
test('successful catalogue refresh invalidates playback only when an eligible exact ID or candidate URL changes',async t=>{
 const f=fixture(t),s=f.create(),changes=[];s.onChanged(change=>changes.push(change));await s.sendMessage({type:'toggle',enabled:true});
 changes.length=0;await s.sendMessage({type:'refresh'});assert.equal(changes.filter(x=>x.catalog).length,0);assert.ok(changes.some(x=>x.catalogState));
 await s.set({allowExternalSources:true});changes.length=0;
 const legacyList=f.server[legacy+'list.json'];f.server[legacy+'list.json']={tracks:{...legacyList.tracks,999:legacy.replace('refs/heads/','')+'tracks/999'}};
 await s.sendMessage({type:'refresh'});assert.equal(changes.filter(x=>x.catalog).length,1);
});
test('regrant of explicit external consent cannot coalesce a new audio request into a revoked prior generation',async t=>{
 const f=fixture(t),s=f.create();await s.set({allowExternalSources:true,enabled:true});await s.sendMessage({type:'status'});
 const url=legacy+'tracks/999';let release;f.server[url]=()=>new Promise(resolve=>{release=()=>resolve(Object.defineProperty(new Response(mp3),'url',{value:url}))});
 const old=s.sendMessage({type:'audio',id:'999'});await new Promise(r=>setImmediate(r));assert.equal(typeof release,'function');
 await s.set({allowExternalSources:false});await s.set({allowExternalSources:true});
 f.server[url]=mp3;
 const fresh=s.sendMessage({type:'audio',id:'999'});await new Promise(r=>setImmediate(r));release();
 assert.equal((await old).code,'revoked');assert.equal((await fresh).ok,true);
});
test('a revised approved URL for the same ID allows a fresh request while old bytes are still pending',async t=>{
 const f=fixture(t),s=f.create();await s.sendMessage({type:'toggle',enabled:true});
 const oldUrl=own+'tracks/42.mp3',newUrl=own+'tracks/42';let release;f.server[oldUrl]=()=>new Promise(resolve=>{release=()=>resolve(Object.defineProperty(new Response(mp3),'url',{value:oldUrl}))});
 const old=s.sendMessage({type:'audio',id:'42'});await new Promise(r=>setImmediate(r));assert.equal(typeof release,'function');
 f.server[own+'catalog.json']=catalog([{...record(),url:newUrl},record(synthetic)]);f.server[newUrl]=mp3;
 await s.sendMessage({type:'refresh'});
 const fresh=s.sendMessage({type:'audio',id:'42'});await new Promise(r=>setImmediate(r));release();
 assert.equal((await old).code,'revoked');assert.equal((await fresh).ok,true);assert.ok(f.requests.includes(newUrl));
});
test('cold audio route reports a short catalog retry instead of consuming the player timeout waiting for metadata',async t=>{
 const f=fixture(t),s=f.create();await s.set({enabled:true});let release;
 f.server[own+'index.json']=()=>new Promise(resolve=>{release=()=>resolve(Object.defineProperty(new Response(JSON.stringify(index)),'url',{value:own+'index.json'}))});
 let timer;
 try{
   const r=await Promise.race([s.sendMessage({type:'audio',id:'42'}),new Promise(resolve=>{timer=setTimeout(()=>resolve({code:'hung'}),2200)})]);
   assert.equal(r.code,'catalog-loading');assert.equal(f.requests.filter(x=>x.includes('/tracks/')).length,0);
 }finally{clearTimeout(timer);release();await s.sendMessage({type:'status'})}
 assert.equal((await s.sendMessage({type:'audio',id:'42'})).ok,true);
});
test('native service prefers documented isolated session.fetch, handles blank Electron response URLs, and omits credentials',async()=>{
 const {electronTransport}=require('../payload/service/index.cjs');const url=own+'catalog.json';let sessionCalls=0,netCalls=0,opts;
 const privateSession={fetch:async(input,init)=>{assert.equal(input,url);opts=init;return new Response('{"ok":true}')},isPersistent:()=>false};
 const fakeElectron={session:{fromPartition:(key,config)=>{assert.equal(key.startsWith('persist:'),false);assert.equal(config.cache,false);sessionCalls++;return privateSession}},net:{request:()=>{netCalls++;throw Error('premature close')}}};
 const transport=electronTransport(fakeElectron),ctrl=new AbortController();
 const r=await transport.fetchImpl(url,{signal:ctrl.signal,cache:'no-cache'});
 assert.equal(transport.networkMode,'electron');assert.equal(sessionCalls,1);assert.equal(netCalls,0);assert.equal(r.url,url);assert.equal(r.redirected,false);
 assert.equal(opts.credentials,'omit');assert.equal(opts.redirect,'error');assert.equal(opts.referrerPolicy,'no-referrer');assert.equal(opts.signal,ctrl.signal);assert.equal(opts.method,'GET');assert.ok(opts.headers['Cache-Control']==='no-cache');
 assert.equal(await new Response(r.body).text(),'{"ok":true}');
});
const bundledFixture=()=>{
 const C=require('../payload/service/core.js');
 const bundledLegacy=legacy+'tracks/999',bundledV2=root+'fcensor-data/FkCensorData_01/refs/heads/main/tracks/43';
 return {generatedAt:Date.now()+3600000,legacy:Object.fromEntries(C.mergeCatalog(new Map([['999',bundledLegacy]]),new Map())),v2:Object.fromEntries(C.mergeCatalog(new Map([['43',bundledV2]]),new Map())),
   legacyNames:{999:{title:'Из встроенного индекса',artists:'Автор'}},v2Names:{43:{title:'Резервная метаинформация',artists:'Автор'}},ownIndex:index,
   ownCatalog:catalog([record()]) // must never be treated as approved audio
 };
};
test('offline first start uses bundled metadata only, preserves explicit external consent and does not invent own approved audio',async t=>{
 const offline=Object.fromEntries([legacy+'list.json',v2+'list_v2.json',legacy+'README.md',v2+'README.md',own+'index.json',own+'catalog.json'].map(url=>[url,Error('offline')]));
 const f=fixture(t,offline,{seedCatalog:bundledFixture(),defaultEnabled:true}),s=f.create();const status=await s.sendMessage({type:'status'});
 assert.equal(f.requests.length,6);assert.equal(status.seedUsed,true);assert.ok(status.seedGeneratedAt<=Date.now());
 assert.equal(status.ownState,'bundled');assert.equal(status.ownIndexCount,2);assert.equal(status.verifiedCount,0);assert.deepEqual(status.ids,[]);
 assert.equal(status.sourceStatus.legacy.state,'bundled');assert.equal(status.sourceStatus.legacy.code,'network');assert.equal(status.sourceStatus.legacy.updatedAt,0);
 assert.equal(status.sourceStatus.ownCatalog.state,'failed');assert.equal((await s.sendMessage({type:'audio',id:'999'})).code,'external-disabled');
 assert.equal(f.requests.length,6);
 await s.set({allowExternalSources:true});const active=await s.sendMessage({type:'status'});
 assert.equal(active.seedCandidateCount,2);assert.ok(active.ids.includes('999')&&active.ids.includes('43'));assert.equal(active.verifiedCount,0);
 assert.equal((await s.sendMessage({type:'search',query:'встроенного'})).results[0].id,'999');
 assert.equal((await s.sendMessage({type:'audio',id:'999'})).code,'network');assert.ok(f.requests.includes(legacy+'tracks/999'));
 const stored=JSON.parse(fs.readFileSync(f.storagePath,'utf8'));assert.deepEqual(stored.cache.legacy,{});assert.equal(stored.cache.ownIndex,null);
 const resumed=await f.create().sendMessage({type:'status'});assert.equal(resumed.sourceStatus.legacy.state,'bundled');assert.ok(resumed.ids.includes('999'));
});
test('fresh successful empty manifest supersedes bundled IDs permanently, including failed refresh and restart',async t=>{
 const seed=bundledFixture(),f=fixture(t,{[legacy+'list.json']:Error('offline'),[own+'catalog.json']:catalog([])},{seedCatalog:seed}),s=f.create();
 await s.set({enabled:true,allowExternalSources:true});assert.ok((await s.sendMessage({type:'status'})).ids.includes('999'));
 f.server[legacy+'list.json']={tracks:{}};const fresh=await s.sendMessage({type:'refresh'});assert.equal(fresh.ids.includes('999'),false);assert.equal(fresh.sourceStatus.legacy.state,'fresh');
 f.server[legacy+'list.json']=Error('offline');const resumed=await f.create().sendMessage({type:'refresh'});
 assert.equal(resumed.ids.includes('999'),false);assert.equal(resumed.sourceStatus.legacy.state,'cached');assert.equal(resumed.sourceStatus.legacy.count,0);
 assert.equal((await s.sendMessage({type:'refresh'})).ids.includes('999'),false);
});

'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const {createBrowserService}=require('../addon/browser-service.cjs');
const C=require('../payload/service/core.js');
const extras=require('../payload/service/supplemental.js');
const OWN='https://raw.githubusercontent.com/Mag1c3R/Yandex-Music-UnCensored-Data/refs/heads/main/';
const EXT='https://raw.githubusercontent.com/Hazzz895/FckCensorData/refs/heads/main/';
const V2='https://raw.githubusercontent.com/fcensor-data/FkCensorData/refs/heads/main/';
const V2Audio='https://raw.githubusercontent.com/fcensor-data/FkCensorData_01/refs/heads/main/tracks/222';
const id='111',ownAudio=OWN+'tracks/'+id+'.mp3',externalAudio=EXT+'tracks/222';
const ownCatalog={schemaVersion:1,version:'1.0.0',count:1,tracks:[{id,title:'Example song',artists:'Example artist',durationMs:1000,status:'verified',url:ownAudio,provenance:{basis:'public_domain',evidenceUrl:'https://example.com/public-domain',verifiedAt:'2020-01-01'}}]};
function fixture(options={}){
 const store=new Map(),calls=[];const mp3=new Uint8Array(200);mp3.set([73,68,51]);
 const sources=new Map([[OWN+'catalog.json',JSON.stringify(ownCatalog)],[EXT+'list.json',JSON.stringify({tracks:{222:externalAudio}})],[V2+'list_v2.json',JSON.stringify({sources:[{tracksStorages:[{urlTemplate:V2Audio.replace('222','%%'),trackIds:['222']}]}]})],[ownAudio,mp3],[externalAudio,mp3]]);
 const fetchImpl=async(url,settings)=>{calls.push([url,settings]);if(options.blocked)throw TypeError('CSP denied'); const b=sources.get(url);if(!b)throw Error('missing fixture');return Object.assign(new Response(b),{fixture:true, /* URL defined below */});};
 const service=createBrowserService(C,extras,{getStorage:()=>({getItem:k=>store.get(k),setItem:(k,v)=>store.set(k,v)}),fetchImpl:async(url,settings)=>{const r=await fetchImpl(url,settings);Object.defineProperty(r,'url',{value:url});return r}});
 return {service,calls,store};
}
test('browser addon only verified records by default, explicit second opt-in permits external catalog',async()=>{
 const {service,calls,store}=fixture();assert.equal((await service.get(['enabled','allowExternalSources'])).enabled,false);
 assert.equal((await service.sendMessage({type:'audio',id})).ok,false);assert.equal(calls.length,0);
 const summary=await service.sendMessage({type:'toggle',enabled:true});assert.equal(summary.count,1);assert.deepEqual(summary.ids,[id]);
 assert.equal((await service.sendMessage({type:'search',query:'Example'})).total,1);
 assert.equal((await service.sendMessage({type:'audio',id:'222'})).ok,false);
 assert.equal((await service.sendMessage({type:'audio',id})).ok,true);
 assert.equal(calls.some(([url])=>url===externalAudio),false);
 await service.set({allowExternalSources:true});assert.ok((await service.sendMessage({type:'catalog'})).ids.includes('222'));
 assert.equal((await service.sendMessage({type:'audio',id:'222'})).ok,true);
 const candidates=calls.map(([url])=>url).filter(url=>url.includes('/tracks/222'));assert.deepEqual(candidates,[V2Audio,externalAudio]);
 const diagnostics=await service.sendMessage({type:'status'});assert.equal(diagnostics.networkMode,'browser');assert.equal(diagnostics.lastAudio.origin,'legacy');assert.equal(diagnostics.lastAudio.state,'ok');assert.equal(diagnostics.sourceStatus.v2.state,'fresh');assert.equal(diagnostics.sourceStatus.legacy.state,'fresh');
 await service.set({allowExternalSources:false});assert.equal((await service.sendMessage({type:'audio',id:'222'})).ok,false);
 assert.equal((await service.sendMessage({type:'audio',id:'../secret',url:'https://attacker.com'})).ok,false);
 assert.equal(calls.every(([,o])=>o.credentials==='omit'&&o.redirect==='error'&&o.referrerPolicy==='no-referrer'),true);
 assert.equal(store.size,1);
});
test('blocked browser network is reported and visual preferences remain available',async()=>{
 const {service}=fixture({blocked:true});const result=await service.sendMessage({type:'toggle',enabled:true});assert.equal(result.ok,true);assert.equal(result.count,0);assert.match(result.error,/CORS|CSP/);assert.equal(result.sourceStatus.ownCatalog.state,'failed');assert.equal(result.networkMode,'browser');
 await service.set({stageMode:'orbit'});assert.equal((await service.get(['stageMode'])).stageMode,'orbit');
});
test('experimental addon embeds local service and guarded original renderer without exposing IPC',()=>{
 const {buildCatalogAddon}=require('../addon/build-catalog.cjs');const text=buildCatalogAddon();
 assert.doesNotThrow(()=>new(require('node:vm').Script)(text));
 assert.doesNotMatch(text,/__YMUC_DESKTOP_API__|\bipcRenderer\b|\bcontextBridge\b|\bnode:fs\b/);
 assert.match(text,/const addonService=createBrowserService\(core,supplemental\)/);
 assert.match(text,/createDesktopChrome\(addonService,location\)/);
 assert.match(text,/location\.origin!=="music-application:\/\/desktop"/);
 assert.equal(require('node:fs').readFileSync(require('node:path').join(__dirname,'../addon/ymuc-desktop.js'),'utf8'),text);
});

test('browser service remains generated from current native catalogue logic',()=>{
 const {buildBrowserService}=require('../addon/sync-browser-service.cjs');
 assert.equal(require('node:fs').readFileSync(require('node:path').join(__dirname,'../addon/browser-service.cjs'),'utf8'),buildBrowserService());
});

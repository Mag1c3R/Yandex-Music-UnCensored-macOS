'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'../payload/renderer');
const read=name=>fs.readFileSync(path.join(root,'source',name),'utf8');
const flush=()=>new Promise(resolve=>setImmediate(resolve));
test('revoking external source consent immediately clears native catalog and drops in-flight audio',async()=>{
  const changes=[],posts=[],pending=[];
  const chrome={runtime:{sendMessage:msg=>new Promise(resolve=>pending.push({msg,resolve}))},
    storage:{onChanged:{addListener:fn=>changes.push(fn)}}};
  const page=vm.createContext({chrome,location:{origin:'music-application://desktop'},setInterval:()=>0,emit:d=>posts.push(d)});
  vm.runInContext('window=globalThis;let listen;window.addEventListener=(type,fn)=>{listen=fn};window.postMessage=d=>emit(d);globalThis.dispatch=d=>listen({data:d,source:window,origin:location.origin})',page);
  vm.runInContext(read('bridge.js'),page);
  pending.shift().resolve({ok:true,enabled:true,ids:['42']});
  await flush();
  page.request={channel:'fk-browser-v1',side:'page',type:'audio',id:'42',token:'request'};
  vm.runInContext('dispatch(request)',page);
  const oldAudio=pending.shift();
  changes[0]({allowExternalSources:{oldValue:true,newValue:false},catalog:{oldValue:0,newValue:1}},'local');
  assert.equal(posts.at(-1).enabled,false);
  oldAudio.resolve({ok:true,mime:'audio/mpeg',base64:'SUQz'});
  await flush();
  assert.ok(!posts.some(p=>p.type==='audio'&&p.token==='request'&&p.ok));
  pending.shift().resolve({ok:true,enabled:true,ids:['42']});
  await flush();
  assert.equal(posts.at(-1).enabled,true);
  assert.notEqual(posts.at(-1).revision,posts[0].revision);
});
test('a later catalog revision with the same ID cannot reuse a stale primary blob',async()=>{
  let n=0;
  const revoked=[],requests=[],timers=new Set();
  class TestURL extends URL {
    static createObjectURL(){return 'blob:fixture-'+(++n)}
    static revokeObjectURL(url){revoked.push(url)}
  }
  const timer=(fn,ms)=>{const t=setTimeout(()=>{timers.delete(t);fn()},ms);timers.add(t);return t};
  const clear=t=>{clearTimeout(t);timers.delete(t)};
  const origin='music-application://desktop';
  const page=vm.createContext({location:{origin,href:origin+'/'},URL:TestURL,Blob,Uint8Array,atob,setTimeout:timer,clearTimeout:clear,
    audioReq:m=>requests.push(m)});
  const run=source=>vm.runInContext(source,page);
  try{
    run(`window=globalThis;const handlers=[];window.addEventListener=(t,fn)=>{if(t==='message')handlers.push(fn)};
      window.postMessage=(data,origin)=>{for(const fn of handlers)fn({data,origin,source:window})};
      window.addEventListener('message',e=>{const d=e.data;if(d.side==='page'&&d.type==='audio'){audioReq(d);window.postMessage({channel:d.channel,side:'extension',type:'audio',token:d.token,ok:true,base64:'SUQz',mime:'audio/mpeg'},location.origin)}});
      class Resource {async getFileInfo({trackId}){return {fileInfo:{trackId,urls:['https://native.invalid/audio'],transport:'encraw'}}}}
      const req=()=>({Resource});req.m={1:function(){return 'get-file-info'}};
      const chunks=[];chunks.push=entry=>{entry[2](req);return 1};window.webpackChunk_N_E=chunks;window.resource=new Resource;
    `);
    run(require(path.join(root,'bundle.cjs')).buildRendererMainBundle());
    const setCatalog=revision=>{
      page.catalog={channel:'fk-browser-v1',side:'extension',type:'catalog',enabled:true,ids:['42'],revision};
      run('window.postMessage(catalog,location.origin)');
    };
    setCatalog(1);
    await new Promise(resolve=>setTimeout(resolve,240));
    assert.equal(run('window.__fkBrowserStatus().hooked'),1);
    // Simulate native player requesting an already playable URL. Return the
    // audio response in a microtask because the original player schedules
    // its waiting record before posting.
    const first=await run("resource.getFileInfo({trackId:'42'})");
    assert.equal(first.fileInfo.transport,'raw');
    const again=await run("resource.getFileInfo({trackId:'42'})");
    assert.equal(again.fileInfo.url,first.fileInfo.url);
    setCatalog(2);
    const after=await run("resource.getFileInfo({trackId:'42'})");
    assert.notEqual(after.fileInfo.url,first.fileInfo.url);
    assert.ok(revoked.includes(first.fileInfo.url));
    assert.equal(requests.length,2);
  }finally{for(const t of timers)clearTimeout(t)}
});

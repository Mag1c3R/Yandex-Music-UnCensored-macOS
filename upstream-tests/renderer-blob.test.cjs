'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const { buildRendererMainBundle }=require('../payload/renderer/bundle.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,timeout=3000){const end=Date.now()+timeout;while(Date.now()<end){if(fn())return;await sleep(20)}throw Error('timed out')}
function fixture(){
  const timers=new Set(),requests=[],revoked=[];
  class U extends URL{static createObjectURL(){return 'blob:music-application://desktop/owned-42'}static revokeObjectURL(v){revoked.push(v)}}
  const timer=(fn,ms)=>{const t=setTimeout(()=>{timers.delete(t);fn()},ms);timers.add(t);return t};
  const clear=t=>{clearTimeout(t);timers.delete(t)};
  const origin='music-application://desktop';
  const context=vm.createContext({URL:U,Blob,Uint8Array,atob,location:{origin,href:origin+'/'},setTimeout:timer,clearTimeout:clear,onAudio:m=>requests.push(m)});
  const run=js=>vm.runInContext(js,context);
  run(`
    window=globalThis;const handlers=[];
    window.addEventListener=(type,fn)=>{if(type==='message')handlers.push(fn)};
    window.postMessage=(data,origin)=>{for(const fn of handlers)fn({data,origin,source:window})};
    window.addEventListener('message',e=>{const d=e.data;if(d.side==='page'&&d.type==='audio'){
      onAudio(d);window.postMessage({channel:d.channel,side:'extension',type:'audio',token:d.token,ok:true,base64:'SUQz',mime:'audio/mpeg'},location.origin)
    }});
    class Media {
      constructor(){this.tagName='AUDIO';this.dataset={};this.paused=true;this.ended=false;this.duration=240;this.currentTime=20;this.volume=.7;this.muted=false;this.playbackRate=1;this.src=''}
      addEventListener(){} play(){this.paused=false;return Promise.resolve()} pause(){this.paused=true} load(){} removeAttribute(k){if(k==='src')this.src=''}
      get currentSrc(){return this.src}
    }
    globalThis.HTMLMediaElement=Media;
    globalThis.native=new Media;globalThis.created=[];
    const link={href:location.origin+'/album/10?trackId=42',textContent:'Test song',getAttribute(){return null}};
    const bar={hidden:false,isConnected:true,getAttribute(){return null},getClientRects(){return [1]},querySelectorAll(){return [link]}};
    globalThis.document={createElement(){const m=new Media;created.push(m);return m},querySelectorAll(s){return s==='audio'?[native]:[bar]}, addEventListener(){}};
    globalThis.navigator={mediaSession:{metadata:{title:'Test song'}}};
    class R {
      async getFileInfo({trackId}){return {downloadInfo:{trackId,urls:['https://native.invalid/audio'],transport:'raw'}}}
      async getFileInfoBatch(){return {downloadInfos:[{trackId:'42',urls:['https://native.invalid/audio'],transport:'raw'}]}}
    }
    const req=()=>({R});req.m={1:function(){return 'getFileInfoBatch'}};
    const chunks=[];chunks.push=entry=>{entry[2](req);return 1};window.webpackChunk_N_E=chunks;window.r=new R;
  `);
  run(buildRendererMainBundle());
  const catalog=revision=>run("window.postMessage({channel:'fk-browser-v1',side:'extension',type:'catalog',enabled:true,ids:['42'],revision:"+revision+"},location.origin)");
  catalog(1);
  return {run,revoked,requests,catalog,close(){for(const t of timers)clearTimeout(t);timers.clear()}};
}
test('stock #t position does not trigger a duplicate fallback after batch resource replacement',async()=>{
  const f=fixture();
  try{
    await waitFor(()=>f.run('__fkBrowserStatus().hooked')===1);
    const result=await f.run('r.getFileInfoBatch()');
    const blob=result.downloadInfos[0].urls[0];
    assert.match(blob,/^blob:/);
    await f.run('native.src='+JSON.stringify(blob+'#t=20')+'; native.play()');
    await sleep(1450);
    assert.equal(f.run('created.length'),0,'already replaced audio must not play twice');
    assert.equal(f.run('native.muted'),false);
    assert.equal(f.run('native.src'),blob+'#t=20','native seek fragment remains untouched');
    assert.equal(f.requests.length,1);
  }finally{f.close()}
});
test('catalog revision retains a live own blob with stock #t fragment, then revokes after source changes',async()=>{
  const f=fixture();
  try{
    await waitFor(()=>f.run('__fkBrowserStatus().hooked')===1);
    const result=await f.run('r.getFileInfoBatch()');
    const blob=result.downloadInfos[0].urls[0];
    await f.run('native.src='+JSON.stringify(blob+'#t=20')+'; native.play()');
    f.catalog(2);
    assert.ok(!f.revoked.includes(blob),'active blob must survive catalog revision');
    f.run("native.src='blob:music-application://desktop/someone-else#t=20'; native.pause()");
    await waitFor(()=>f.revoked.includes(blob));
  }finally{f.close()}
});
test('query or merely similar foreign blob is not considered issued native audio',async()=>{
  for(const suffix of ['?unexpected=1#t=20','-foreign#t=20']){
    const f=fixture();
    try{
      await waitFor(()=>f.run('__fkBrowserStatus().hooked')===1);
      const result=await f.run('r.getFileInfoBatch()');
      const blob=result.downloadInfos[0].urls[0];
      await f.run('native.src='+JSON.stringify(blob+suffix)+'; native.play()');
      await waitFor(()=>f.run('created.length')===1);
      assert.equal(f.run('native.src'),blob+suffix,'never rewrite the actual source');
    }finally{f.close()}
  }
});

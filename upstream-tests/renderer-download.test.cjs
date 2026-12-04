'use strict';
// «Скачать» in the desktop app: its downloader accepts only «encraw» file info (AES-CTR key +
// byte ranges). Base tracks must be saved as the base's original, encrypted the way the app
// decrypts its downloads.
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const { buildRendererMainBundle }=require('../payload/renderer/bundle.cjs');
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(fn,timeout=3000){const end=Date.now()+timeout;while(Date.now()<end){if(fn())return;await sleep(20)}throw Error('timed out')}

// The base's audio: an ID3 header and enough bytes for several ranges.
const PLAIN=Buffer.concat([Buffer.from('ID3'),Buffer.alloc(997,7)]);

function fixture({audioOk=true}={}){
  const timers=new Set(),blobs=new Map();let n=0;
  class U extends URL{static createObjectURL(b){const url='blob:music-application://desktop/b'+(++n);blobs.set(url,b);return url}static revokeObjectURL(v){blobs.delete(v)}}
  const timer=(fn,ms)=>{const t=setTimeout(()=>{timers.delete(t);fn()},ms);timers.add(t);return t};
  const clear=t=>{clearTimeout(t);timers.delete(t)};
  const origin='music-application://desktop';
  const fetchBlob=async url=>{const b=blobs.get(url);if(!b)throw Error('no blob '+url);return {arrayBuffer:()=>b.arrayBuffer()}};
  const context=vm.createContext({URL:U,Blob,Uint8Array,ArrayBuffer,atob,crypto:globalThis.crypto,fetch:fetchBlob,location:{origin,href:origin+'/'},setTimeout:timer,clearTimeout:clear,AUDIO:PLAIN.toString('base64'),AUDIO_OK:audioOk});
  const run=js=>vm.runInContext(js,context);
  run(`
    window=globalThis;const handlers=[];
    window.addEventListener=(type,fn)=>{if(type==='message')handlers.push(fn)};
    window.postMessage=(data,origin)=>{for(const fn of handlers)fn({data,origin,source:window})};
    window.addEventListener('message',e=>{const d=e.data;if(d.side==='page'&&d.type==='audio'){
      window.postMessage({channel:d.channel,side:'extension',type:'audio',token:d.token,ok:AUDIO_OK,base64:AUDIO,mime:'audio/mpeg'},location.origin)
    }});
    globalThis.document={createElement(){return {}},querySelectorAll(){return []},addEventListener(){}};
    globalThis.navigator={};
    globalThis.nativeRanges=0;
    class R {
      async getFileInfo({trackId,transports}){return {downloadInfo:{trackId,urls:['https://native.invalid/audio'],transport:transports[0],key:'00112233445566778899aabbccddeeff',codec:'flac'}}}
      async getFileInfoBatch(){return {downloadInfos:[]}}
      async getByteRange(){nativeRanges++;return {data:new ArrayBuffer(1),contentLength:1,contentRange:'bytes 0-0/1'}}
    }
    const req=()=>({R});req.m={1:function(){return 'get-file-info getFileInfoBatch'}};
    const chunks=[];chunks.push=entry=>{entry[2](req);return 1};window.webpackChunk_N_E=chunks;window.r=new R;
  `);
  run(buildRendererMainBundle());
  run("window.postMessage({channel:'fk-browser-v1',side:'extension',type:'catalog',enabled:true,ids:['42'],revision:1},location.origin)");
  return {run,close(){for(const t of timers)clearTimeout(t);timers.clear()}};
}

// Exactly what the app does with a downloaded file (6820 chunk, «es»).
async function appDecrypt(hexKey,data){
  const key=await crypto.subtle.importKey('raw',new Uint8Array(hexKey.match(/.{1,2}/g).map(x=>parseInt(x,16))),{name:'AES-CTR'},false,['encrypt','decrypt']);
  return Buffer.from(await crypto.subtle.decrypt({name:'AES-CTR',counter:new Uint8Array(16),length:128},key,data));
}

// Exactly how the app's downloader walks the file (chunkSize ranges until content-range total).
async function download(f,src,chunk=300){
  let total=null,loaded=0;const parts=[];
  for(;;){
    const end=total===null||loaded+chunk<total?loaded+chunk-1:total;
    const r=await f.run('r.getByteRange('+JSON.stringify({srcUrl:src,start:loaded,end})+')');
    loaded+=r.contentLength;total=Number(r.contentRange.split('/')[1]);parts.push(Buffer.from(r.data));
    if(!(total!==null&&loaded<total))break;
  }
  assert.equal(loaded,total);
  return Buffer.concat(parts);
}

test('a base track is downloaded as the encrypted original, the way the app decrypts it',async()=>{
  const f=fixture();
  try{
    await waitFor(()=>f.run('__fkBrowserStatus().hooked')===1);
    const info=(await f.run("r.getFileInfo({tsInSeconds:1,trackId:42,quality:'hq',codecs:['flac','mp3'],transports:['encraw'],sign:'s'})")).downloadInfo;
    assert.equal(info.transport,'encraw');
    assert.equal(info.codec,'mp3');
    assert.match(info.key,/^[0-9a-f]{32}$/);
    assert.notEqual(info.key,'00112233445566778899aabbccddeeff','never the native key');
    assert.match(info.urls[0],/^blob:/);
    const encrypted=await download(f,info.urls[0]);
    assert.notDeepEqual(encrypted,PLAIN,'stored encrypted');
    assert.deepEqual(await appDecrypt(info.key,encrypted),PLAIN);
    assert.equal(f.run('nativeRanges'),0,'ranges of the base copy never reach the network');
  }finally{f.close()}
});

test('playback requests (with fromPromoLanding) still get the plain replacement',async()=>{
  const f=fixture();
  try{
    await waitFor(()=>f.run('__fkBrowserStatus().hooked')===1);
    const info=(await f.run("r.getFileInfo({tsInSeconds:1,trackId:42,quality:'hq',codecs:['mp3'],transports:['encraw'],sign:'s',fromPromoLanding:undefined})")).downloadInfo;
    assert.equal(info.transport,'raw');
    assert.equal(info.key,undefined);
    assert.match(info.urls[0],/^blob:/);
  }finally{f.close()}
});

test('other tracks and native ranges are untouched',async()=>{
  const f=fixture();
  try{
    await waitFor(()=>f.run('__fkBrowserStatus().hooked')===1);
    const info=(await f.run("r.getFileInfo({tsInSeconds:1,trackId:7,quality:'hq',codecs:['flac'],transports:['encraw'],sign:'s'})")).downloadInfo;
    assert.equal(info.key,'00112233445566778899aabbccddeeff');
    assert.equal(info.urls[0],'https://native.invalid/audio');
    await f.run("r.getByteRange({srcUrl:'https://native.invalid/audio',start:0,end:0})");
    assert.equal(f.run('nativeRanges'),1);
  }finally{f.close()}
});

test('without the base audio the download fails instead of saving the censored version',async()=>{
  const f=fixture({audioOk:false});
  try{
    await waitFor(()=>f.run('__fkBrowserStatus().hooked')===1);
    await assert.rejects(f.run("r.getFileInfo({tsInSeconds:1,trackId:42,quality:'hq',codecs:['flac'],transports:['encraw'],sign:'s'})"),/base audio unavailable/);
  }finally{f.close()}
});

'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'../payload/renderer');
const location={href:'music-application://desktop/album/10',origin:'music-application://desktop'};
test('desktop album track query IDs are accepted strictly, never from arbitrary or conflicting links',()=>{
  const {trackIdFromNativeUrl}=require(path.join(root,'desktop-track.cjs'));
  for(const [url,id] of [
    ['/album/10?trackId=42','42'],
    ['/album/10/track/42','42'],
    ['/track/42','42'],
    ['/album/10/track/42?trackId=99',''],
    ['/album/10?trackId=42&trackId=99',''],
    ['/album/10?trackId=abc',''],
    ['/artist/10?trackId=42',''],
    ['https://music.yandex.ru/album/10?trackId=42',''],
    ['music-application://desktop.evil/album/10?trackId=42',''],
  ]) assert.equal(trackIdFromNativeUrl(url,location),id,url);
});
test('desktop read-only model fallback requires a visible player ancestor and matching current title',()=>{
  const {readDesktopTrackIdentity}=require(path.join(root,'desktop-track.cjs'));
  const model={isRootModel:true,sonataState:{entityMeta:{id:42,title:'Новая песня'}}};
  const node={hidden:false,isConnected:true,getAttribute:()=>null,getClientRects:()=>[1],
    __reactFiberFixture:{memoizedProps:{value:null},return:{memoizedProps:{value:model}}}};
  const doc={querySelectorAll:()=>[node]};
  assert.deepEqual(readDesktopTrackIdentity(doc,location,'Новая песня'),{id:'42',title:'новая песня'});
  assert.equal(readDesktopTrackIdentity(doc,location,'Другая'),null);
  assert.equal(readDesktopTrackIdentity(doc,location,''),null);
  assert.equal(readDesktopTrackIdentity(doc,{href:'https://music.yandex.ru/'},'Новая песня'),null);
  node.hidden=true;
  assert.equal(readDesktopTrackIdentity(doc,location,'Новая песня'),null);
});
test('native status handshake accepts only same-window, exact origin and current token',async()=>{
  const {createPlayerMonitor}=require(path.join(root,'desktop-health.cjs'));
  let receive,posted;
  const world={
    addEventListener(_type,callback){receive=callback},
    postMessage(data,origin){posted={data,origin}},
  };
  const mon=createPlayerMonitor(location,world,{setTimeout,clearTimeout});
  const result=mon.read();
  assert.equal(posted.origin,location.origin);
  const message={channel:'fk-browser-v1',side:'page',type:'player-status',token:posted.data.token,
    enabled:true,hooked:2,count:3,hasMedia:true,runtime:true,scans:3};
  receive({source:{},origin:location.origin,data:message});
  receive({source:world,origin:'https://evil.invalid',data:message});
  receive({source:world,origin:location.origin,data:{...message,token:'stale'}});
  receive({source:world,origin:location.origin,data:message});
  assert.deepEqual(await result,{state:'ready',enabled:true,hooked:2,count:3,hasMedia:true,runtime:true,scans:3});
});
test('opaque desktop origin does not emit a wildcard status request',async()=>{
  const {createPlayerMonitor}=require(path.join(root,'desktop-health.cjs'));
  const world={addEventListener(){},postMessage(){assert.fail('opaque origin must not post')}};
  assert.deepEqual(await createPlayerMonitor({...location,origin:'null'},world).read(),{state:'origin'});
});
test('a failed optional visual component cannot abort the settings startup path',()=>{
  const {runRendererComponent}=require(path.join(root,'desktop-health.cjs'));
  const states={};let mounted=false;
  runRendererComponent(states,'theme',()=>{throw Error('DOM changed')});
  runRendererComponent(states,'settings',()=>{mounted=true});
  assert.deepEqual(states,{theme:'failed',settings:'started'});
  assert.equal(mounted,true);
});
test('opaque desktop URL still accepts trusted album artwork in atmosphere source',async()=>{
  const fs=require('node:fs');
  const cover='https://music-avatars.music.yandex.net/get-music-content/42/abc/400x400';
  const attrs=new Map(),vars=new Map();
  const element={getAttribute:key=>attrs.get(key)||null,setAttribute:(k,v)=>attrs.set(k,v),removeAttribute:k=>attrs.delete(k),
    style:{getPropertyValue:k=>vars.get(k)||'',setProperty:(k,v)=>vars.set(k,v),removeProperty:k=>vars.delete(k)}};
  const navigator={mediaSession:{metadata:{title:'Трек',artist:'Артист',artwork:[{src:cover,sizes:'400x400'}]}}};
  const context=vm.createContext({URL,location:{href:'music-application://desktop/',origin:'null'},navigator,
    document:{documentElement:element,body:null,hidden:false,querySelectorAll:()=>[],addEventListener(){},removeEventListener(){}},
    window:{addEventListener(){},removeEventListener(){}},chrome:{storage:{local:{get:async()=>({themeEnabled:true})},onChanged:{addListener(){}}}},
    Image:class {},setInterval:()=>1,clearInterval(){},setTimeout:()=>1,clearTimeout(){}});
  vm.runInContext(fs.readFileSync(path.join(root,'source/theme.js'),'utf8'),context);
  await new Promise(resolve=>setImmediate(resolve));
  assert.equal(attrs.get('data-fc-has-cover'),'on');
  assert.equal(vars.get('--fc-cover'),'url("'+cover+'")');
});
test('native player status replies from real bundled adapter, not reconstructed UI data',async()=>{
  let reply;
  const context=vm.createContext({URL,Blob,Uint8Array,atob,location,emit:d=>{if(d.type==='player-status')reply=d},
    setTimeout:()=>1,clearTimeout(){}});
  vm.runInContext(`
    window=globalThis;
    const handlers=[];
    window.addEventListener=(type,fn)=>{if(type==='message')handlers.push(fn)};
    window.postMessage=(data,origin)=>{emit(data);for(const fn of handlers)fn({data,origin,source:window})};
  `,context);
  vm.runInContext(require(path.join(root,'bundle.cjs')).buildRendererMainBundle(),context);
  vm.runInContext("window.postMessage({channel:'fk-browser-v1',side:'extension',type:'player-status-request',token:'status-1'},location.origin)",context);
  assert.equal(reply.token,'status-1');
  assert.equal(reply.enabled,false);
  assert.equal(reply.hooked,0);
  assert.equal(reply.runtime,false);
  assert.equal(reply.hasMedia,false);
  assert.equal(reply.count,0);
});
test('isolated startup still mounts a usable settings panel when optional search crashes',async()=>{
  class Node {
    constructor(tag){this.tagName=tag.toUpperCase();this.id='';this.children=[];this.attrs={};this.dataset={};this.listeners={};this.hidden=false;
      this.style={setProperty(){},removeProperty(){},getPropertyValue(){return ''}};
    }
    setAttribute(k,v){this.attrs[k]=String(v);if(k==='id')this.id=String(v);if(k==='hidden')this.hidden=true}
    getAttribute(k){return this.attrs[k]??null}
    removeAttribute(k){delete this.attrs[k]}
    append(...nodes){for(const node of nodes){node.parentNode=this;this.children.push(node)}}
    remove(){if(this.parentNode)this.parentNode.children=this.parentNode.children.filter(x=>x!==this);this.parentNode=null}
    get isConnected(){return !!this.parentNode||this.tagName==='HTML'}
    attachShadow(){this.shadow=new Node('shadow');return this.shadow}
    getElementById(id){for(const node of this.children){if(node.id===id)return node;const child=node.getElementById?.(id);if(child)return child}return null}
    addEventListener(type,fn){this.listeners[type]=fn}
    removeEventListener(){}
    querySelectorAll(){return []}
    focus(){}
  }
  const doc=new Node('document');doc.documentElement=new Node('html');doc.body=null;doc.hidden=false;doc.visibilityState='hidden';
  doc.getElementById=id=>doc.documentElement.getElementById(id);
  let failed=false;
  doc.createElement=tag=>{if(!failed&&tag==='div'){failed=true;throw Error('search startup fixture failure')}return new Node(tag)};
  doc.createElementNS=(_namespace,tag)=>new Node(tag);
  doc.createTextNode=text=>Object.assign(new Node('#text'),{textContent:text});
  const api={
    version:1,
    async sendMessage(){return {ok:true,enabled:false,count:0,restored:0,ownIndexCount:1,ownAudioCount:0,ownState:'ready'}},
    async get(keys){return Object.fromEntries(keys.map(k=>[k,k==='themeEnabled'?false:undefined]))},
    async set(){},onChanged(){}
  };
  const ctx=vm.createContext({document:doc,location,URL,Intl,navigator:{},__YMUC_DESKTOP_API__:api,
    setTimeout:()=>1,clearTimeout(){},setInterval:()=>1,clearInterval(){},MutationObserver:class{observe(){}},
  });
  vm.runInContext('window=globalThis;window.addEventListener=()=>{};window.removeEventListener=()=>{};window.postMessage=()=>{};',ctx);
  vm.runInContext(require(path.join(root,'bundle.cjs')).buildRendererIsolatedBundle(),ctx);
  await new Promise(resolve=>setImmediate(resolve));
  const host=doc.getElementById('ymuc-desktop-settings-root');
  assert.ok(host);
  assert.equal(host.shadow.getElementById('ymuc-settings-toggle').textContent,'⚙ UnCensored');
  assert.match(host.shadow.getElementById('startupComponents').textContent,/Ошибка запуска: поиск/);
  assert.equal(host.shadow.getElementById('count').textContent,'0');
});

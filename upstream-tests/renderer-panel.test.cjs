'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs'),path=require('node:path'),vm=require('node:vm');
const root=path.join(__dirname,'../payload/renderer');
const {isMusicLocation,createDesktopChrome}=require(path.join(root,'desktop-runtime.cjs'));
const source=fs.readFileSync(path.join(root,'source','popup.js'),'utf8');
const markup=JSON.parse(fs.readFileSync(path.join(root,'source','popup-dom.json'),'utf8'));
const ids=[];
function visit(n){if(typeof n==='string')return;if(n.attrs?.id)ids.push(n.attrs.id);for(const child of n.children||[])visit(child)}
visit(markup);
const flush=()=>new Promise(resolve=>setImmediate(resolve));
function fixture({unavailable=false,noOwnAudio=false,delayRefresh=false,bundled=false}={}){
  const location={href:'music-application://desktop/home'};
  const elements=new Map(ids.map(id=>[id,{checked:false,disabled:false,hidden:false,textContent:'',value:'',dataset:{},attrs:{},events:new Map(),
    setAttribute(k,v){this.attrs[k]=v},removeAttribute(k){delete this.attrs[k]},
    addEventListener(type,fn){this.events.set(type,fn)},focus(){},select(){}
  }]));
  const saved={enabled:true,themeEnabled:true,stageMode:'cover',stageIntensity:65,stageParticles:false,allowExternalSources:false};
  const calls=[],writes=[],listeners=new Set();
  let releaseRefresh;
  const status=()=>({ok:true,enabled:saved.enabled,count:noOwnAudio?(saved.allowExternalSources?2:0):3,restored:noOwnAudio?0:1,ownIndexCount:100,ownAudioCount:noOwnAudio?0:1,
    availabilityCode:noOwnAudio&&!saved.allowExternalSources?'external-disabled':'candidates',
    externalAllowed:saved.allowExternalSources,externalCount:bundled?2556:200,externalPlayableCount:saved.allowExternalSources?2:0,
    ...(bundled?{candidateCount:saved.allowExternalSources?2556:0,ownIndexCount:2556,ownAudioCount:0,ownState:'bundled',sourceStatus:{legacy:{state:'bundled',count:1516,code:'network'},ownIndex:{state:'bundled',count:2556,code:'network'}}}:{})});
  const api={
    get:async keys=>Object.fromEntries(keys.map(k=>[k,saved[k]])),
    set:async values=>{
      writes.push(values);const patch={};
      for(const [k,v] of Object.entries(values)){patch[k]={oldValue:saved[k],newValue:v};saved[k]=v}
      for(const fn of listeners)fn(patch,'local');
    },
    onChanged(fn){listeners.add(fn)},
    async sendMessage(msg){calls.push(msg);if(unavailable){unavailable=false;return {ok:false,error:'Служба недоступна'}}if(msg.type==='toggle')saved.enabled=msg.enabled;if(delayRefresh&&msg.type==='refresh'){const snapshot=status();await new Promise(resolve=>{releaseRefresh=resolve});return snapshot}return status()}
  };
  const chrome=createDesktopChrome(api,location);
  let closed=0,openedSearch=0;
  chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
    if(msg.kind==='open-restored'){openedSearch++;reply({ok:true})}
    if(msg.type==='native-theme-status')reply({ok:true,fullscreen:false,wave:false,cover:false,theme:true,backdrop:true})
  });
  const settingsRoot={getElementById:id=>elements.get(id),addEventListener(){}};
  const ctx=vm.createContext({settingsRoot,closeSettings(){closed++},settingsVisible:()=>false,chrome,URL,isMusicLocation,setTimeout,clearTimeout,
    rendererComponents:{bridge:'started',theme:'started',search:'started'}, playerMonitor:{read:async()=>({state:'ready',enabled:true,hooked:1,count:3,hasMedia:true,runtime:true,scans:1})},
    document:{visibilityState:'hidden',addEventListener(){}},window:{addEventListener(){}},navigator:{},console});
  vm.runInContext(source,ctx,{filename:'desktop-popup.js'});
  return {elements,saved,calls,writes,flush,releaseRefresh:()=>releaseRefresh?.(),
    get closed(){return closed},get openedSearch(){return openedSearch},
    fire:(id,type,event)=>elements.get(id).events.get(type)?.(event)
  };
}
test('desktop popup uses the original mode controls and saved preferences',async()=>{
  const f=fixture();await f.flush();
  assert.equal(f.elements.get('modeCover').attrs['aria-pressed'],'true');
  await f.fire('modeOrbit','click',{isTrusted:true});await f.flush();
  assert.equal(f.saved.stageMode,'orbit');
  assert.equal(f.elements.get('modeOrbit').attrs['aria-pressed'],'true');
  assert.equal(f.elements.get('stageCapture').disabled,true);
  assert.match(f.elements.get('stageCapture').textContent,/недоступен/);
});
test('external sources can only be enabled by genuine user action, and can always be disabled',async()=>{
  const f=fixture();await f.flush();
  const checkbox=f.elements.get('allowExternalSources');
  assert.equal(checkbox.checked,false);
  checkbox.checked=true;
  await f.fire('allowExternalSources','change',{isTrusted:false});await f.flush();
  assert.equal(f.saved.allowExternalSources,false);
  assert.equal(checkbox.checked,false);
  assert.equal(f.writes.length,0);
  checkbox.checked=true;
  await f.fire('allowExternalSources','change',{isTrusted:true});await f.flush();
  assert.equal(f.saved.allowExternalSources,true);
  assert.equal(checkbox.checked,true);
  checkbox.checked=false;
  await f.fire('allowExternalSources','change',{isTrusted:false});await f.flush();
  assert.equal(f.saved.allowExternalSources,false);
});
test('clicking restored tracks closes only settings, not the desktop app',async()=>{
  const f=fixture();await f.flush();
  await f.fire('open','click',{isTrusted:true});await f.flush();
  assert.equal(f.openedSearch,1);
  assert.equal(f.closed,1);
});

test('unreachable service reports unavailable, unknown counts, and a working retry',async()=>{
  const f=fixture({unavailable:true});await f.flush();
  assert.match(f.elements.get('state').textContent,/недоступна/i);
  assert.equal(f.elements.get('count').textContent,'—');
  assert.equal(f.elements.get('enabled').disabled,true);
  assert.equal(f.elements.get('refresh').disabled,false);
  await f.fire('refresh','click',{isTrusted:true});await f.flush();
  assert.equal(f.elements.get('enabled').disabled,false);
  assert.equal(f.elements.get('count').textContent,'3');
  assert.match(f.elements.get('startupService').textContent,/подключена/i);
  assert.match(f.elements.get('startupPlayer').textContent,/распознан/i);
});

test('empty own audio explains why anti-censorship cannot play and surfaces explicit source consent beside switch',async()=>{
  const f=fixture({noOwnAudio:true});await f.flush();
  assert.match(f.elements.get('state').textContent,/Нет доступных аудиозаписей/i);
  assert.match(f.elements.get('externalStatus').textContent,/внешние источники выключены/i);
  assert.equal(f.elements.get('allowExternalSources').checked,false);
  const sections=markup.children.filter(n=>typeof n==='object'&&n.tag==='section');
  const cls=n=>n.attrs?.class;
  assert.ok(sections.findIndex(n=>cls(n)==='consent')<sections.findIndex(n=>cls(n)==='theme-panel'));
  f.elements.get('allowExternalSources').checked=true;
  await f.fire('allowExternalSources','change',{isTrusted:true});await f.flush();
  assert.match(f.elements.get('state').textContent,/есть кандидаты/i);
});

test('external consent update is not lost while a previous catalog refresh is in flight',async()=>{
  const f=fixture({noOwnAudio:true,delayRefresh:true});await f.flush();
  const refreshing=f.fire('refresh','click',{isTrusted:true});await f.flush();
  f.elements.get('allowExternalSources').checked=true;
  await f.fire('allowExternalSources','change',{isTrusted:true});await f.flush();
  f.releaseRefresh();await refreshing;await f.flush();
  assert.match(f.elements.get('state').textContent,/есть кандидаты/i);
  assert.ok(f.saved.allowExternalSources);
});

test('bundled metadata is identified as a reserve index, not offline playable audio',async()=>{
  const f=fixture({bundled:true,noOwnAudio:true});await f.flush();
  f.elements.get('allowExternalSources').checked=true;
  await f.fire('allowExternalSources','change',{isTrusted:true});await f.flush();
  assert.match(f.elements.get('state').textContent,/резервный индекс/i);
  assert.match(f.elements.get('state').textContent,/аудио требует сети/i);
  assert.match(f.elements.get('ownStatus').textContent,/встроенный индекс/i);
  assert.match(f.elements.get('startupSources').textContent,/встроенный индекс/i);
  assert.match(f.elements.get('startupSources').textContent,/network/);
});

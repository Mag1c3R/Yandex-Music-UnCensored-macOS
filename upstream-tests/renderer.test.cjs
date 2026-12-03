'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const fs=require('node:fs');
const path=require('node:path');
const root=path.join(__dirname,'../payload/renderer');
const runtime=()=>require(path.join(root,'desktop-runtime.cjs'));
const bundle=()=>require(path.join(root,'bundle.cjs'));
const location={href:'music-application://desktop/album/10/track/1',origin:'music-application://desktop'};
function apiFixture(){
  let storage={themeEnabled:true,stageMode:'cover'};
  const changes=new Set(), calls=[];
  const api={
    async get(keys){return Object.fromEntries(keys.map(k=>[k,storage[k]]))},
    async set(values){const patch={};for(const [k,v] of Object.entries(values)){patch[k]={oldValue:storage[k],newValue:v};storage[k]=v}for(const fn of changes)fn(patch,'local')},
    async sendMessage(message){calls.push(message);return {ok:true}},
    onChanged(fn){changes.add(fn);return ()=>changes.delete(fn)}
  };
  return {api,calls};
}
test('real desktop scheme is approved, opaque origins never get a wildcard bridge',()=>{
  const {isMusicLocation,canBridge}=runtime();
  assert.equal(isMusicLocation(location),true);
  assert.equal(canBridge(location),true);
  assert.equal(canBridge({...location,origin:'null'}),false);
  assert.equal(isMusicLocation({href:'music-application://desktop.evil/'}),false);
  assert.equal(isMusicLocation({href:'music-application://other/'}),false);
  assert.equal(isMusicLocation({href:'https://music.yandex.ru/'}),true);
  assert.equal(isMusicLocation({href:'https://music.yandex.ru.evil/'}),false);
  assert.equal(isMusicLocation({href:'https://x@music.yandex.ru/'}),false);
});
test('desktop runtime reads settings, writes settings, and forwards actual change events',async()=>{
  const {api}=apiFixture();
  const chrome=runtime().createDesktopChrome(api,location);
  const changes=[];
  chrome.storage.onChanged.addListener((patch,area)=>changes.push([patch,area]));
  assert.deepEqual(await chrome.storage.local.get(['stageMode']),{stageMode:'cover'});
  await chrome.storage.local.set({stageMode:'orbit'});
  assert.deepEqual(await chrome.storage.local.get(['stageMode']),{stageMode:'orbit'});
  assert.deepEqual(changes,[[{stageMode:{oldValue:'cover',newValue:'orbit'}},'local']]);
});
test('desktop local dispatch opens restored search and native diagnostics with a trusted private sender',async()=>{
  const {api,calls}=apiFixture();
  const chrome=runtime().createDesktopChrome(api,location);
  const sent=[];
  chrome.runtime.onMessage.addListener((msg,sender,reply)=>{
    sent.push(msg);
    assert.equal(sender.id,chrome.runtime.id);
    assert.equal(sender.url,chrome.runtime.getURL('popup.html'));
    if(msg.kind==='open-restored')reply({ok:true});
    else if(msg.type==='native-theme-status')reply({ok:true,theme:true});
  });
  assert.deepEqual(await chrome.tabs.query({active:true,currentWindow:true}),[{id:0,url:location.href}]);
  assert.deepEqual(await chrome.tabs.sendMessage(0,{kind:'open-restored'}),{ok:true});
  assert.deepEqual(await chrome.tabs.sendMessage(0,{type:'native-theme-status'}),{ok:true,theme:true});
  assert.equal((await chrome.tabs.sendMessage(0,{type:'stage-spectrum',active:true})).ok,false);
  assert.equal((await chrome.tabs.sendMessage(1,{kind:'open-restored'})).ok,false);
  assert.equal(sent.length,2);
  assert.deepEqual(calls,[]);
});
test('unsupported capture is explicit and the service receives only known messages',async()=>{
  const {api,calls}=apiFixture();
  const chrome=runtime().createDesktopChrome(api,location);
  assert.equal((await chrome.runtime.sendMessage({type:'stage-capture-start',tabId:0})).ok,false);
  assert.equal((await chrome.runtime.sendMessage({type:'stage-capture-status',tabId:0})).active,false);
  assert.equal((await chrome.runtime.sendMessage({type:'not-supported'})).ok,false);
  assert.deepEqual(await chrome.runtime.sendMessage({type:'search',query:'hello'}),{ok:true});
  assert.deepEqual(calls,[{type:'search',query:'hello'}]);
});
test('missing desktop bridge reports unavailable instead of using site chrome or local storage',async()=>{
  const chrome=runtime().createDesktopChrome(undefined,location);
  const response=await chrome.runtime.sendMessage({type:'status'});
  assert.equal(response.ok,false);
  assert.match(response.error,/недоступ/i);
  await assert.rejects(chrome.storage.local.set({stageMode:'orbit'}));
});
test('main and isolated payloads are valid JS and keep the service API outside the native playback world',()=>{
  const {buildRendererMainBundle,buildRendererIsolatedBundle,buildRendererCSS}=bundle();
  const main=buildRendererMainBundle(), isolated=buildRendererIsolatedBundle();
  assert.doesNotThrow(()=>new vm.Script(main));
  assert.doesNotThrow(()=>new vm.Script(isolated));
  assert.match(main,/FKBrowserCore/);
  assert.match(main,/__fkBrowserInstalled/);
  assert.doesNotMatch(main,/__YMUC_DESKTOP_API__/);
  assert.match(isolated,/__YMUC_DESKTOP_API__/);
  assert.match(isolated,/const chrome\s*=/);
  assert.doesNotMatch(isolated,/(?:window|globalThis)\.chrome\s*=/);
  assert.match(isolated,/ymuc-desktop-settings-root/);
  assert.match(isolated,/stageMode/);
  assert.match(isolated,/Свои аудио/);
  assert.match(buildRendererCSS(),/data-fc-stage-mode="orbit"/);
});
test('settings preserve the three visual modes and explicitly state the capture limitation',()=>{
  const {buildRendererIsolatedBundle}=bundle();
  const source=buildRendererIsolatedBundle();
  for(const name of ['modeCover','modePulse','modeOrbit','stageIntensity','stageParticles','waveDiagnostics'])assert.match(source,new RegExp(name));
  assert.match(source,/спектр|спектральн/i);
  assert.doesNotMatch(source,/аудио из старых источников/);
  assert.doesNotMatch(source,/chrome\.tabs\.create/);
});
test('external sources have explicit opt-in, clear provenance, and default off',()=>{
  const {buildRendererIsolatedBundle}=bundle();
  const source=buildRendererIsolatedBundle();
  assert.match(source,/allowExternalSources:false/);
  assert.match(source,/id[": ]+"?allowExternalSources/);
  assert.match(source,/Внешние источники/);
  assert.match(source,/права не проверены/i);
  assert.match(source,/ВНЕШНИЙ/);
});

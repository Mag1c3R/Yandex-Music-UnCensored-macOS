'use strict';
const assert=require('node:assert/strict');
const test=require('node:test');
const fs=require('node:fs');
const path=require('node:path');
const vm=require('node:vm');
const root=path.join(__dirname,'../addon');
const {createAddonStorage,isAddonLocation}=require(path.join(root,'runtime.cjs'));
const {buildAddon}=require(path.join(root,'build.cjs'));
function fixture(raw){
  const values=new Map(raw===undefined?[]:[['ymuc:desktop:visual:v1',raw]]);
  return {values,localStorage:{getItem:key=>values.get(key),setItem:(key,value)=>values.set(key,value)},target:{addEventListener(){}}};
}
test('parent host addon accepts only desktop music renderer, not external origins',()=>{
  assert.equal(isAddonLocation({href:'music-application://desktop/home'}),true);
  for(const href of ['music-application://desktop.evil/home','music-application://user@desktop/home','music-application://desktop:44/home','https://music.yandex.ru/','file:///c:/test','about:blank'])assert.equal(isAddonLocation({href}),false);
});
test('visual preferences are namespaced, normalized and do not touch unrelated local storage',async()=>{
  const f=fixture('{"themeEnabled":false,"stageMode":"oops","stageIntensity":999,"enabled":true,"__proto__":{"polluted":true}}');
  f.values.set('account','untouched');
  const api=createAddonStorage(()=>f.localStorage,f.target);
  const changes=[];api.storage.onChanged.addListener((patch,area)=>changes.push([patch,area]));
  assert.deepEqual(await api.storage.local.get(['themeEnabled','stageMode','stageIntensity','stageParticles','enabled']),{themeEnabled:false,stageMode:'cover',stageIntensity:100,stageParticles:false});
  await api.storage.local.set({stageMode:'pulse',stageParticles:true,stageIntensity:-2,enabled:true});
  assert.equal(f.values.get('account'),'untouched');
  assert.deepEqual(JSON.parse(f.values.get('ymuc:desktop:visual:v1')),{themeEnabled:false,stageMode:'pulse',stageIntensity:0,stageParticles:true});
  assert.deepEqual(changes,[[{stageMode:{oldValue:'cover',newValue:'pulse'},stageIntensity:{oldValue:100,newValue:0},stageParticles:{oldValue:false,newValue:true}},'local']]);
});
test('storage denial uses memory only and reports failure, not a crash',async()=>{
  const api=createAddonStorage(()=>{throw Error('blocked')},{});
  assert.equal(await api.storage.local.set({themeEnabled:false}),false);
  assert.equal((await api.storage.local.get(['themeEnabled'])).themeEnabled,false);
});
test('addon scripts are directly loadable, visual only, without Node or external fetch',()=>{
  const built=buildAddon();
  assert.doesNotThrow(()=>new vm.Script(built.js));
  assert.match(built.js,/FKThemeState/);
  assert.match(built.js,/FKNativeAtmosphere/);
  assert.match(built.js,/Обложка/);assert.match(built.js,/Пульс/);assert.match(built.js,/Орбита/);
  assert.match(built.js,/без замены аудио/);
  assert.doesNotMatch(built.js,/\b(?:require|fetch|ipcRenderer|XMLHttpRequest)\s*\(/);
  assert.doesNotMatch(built.js,/__YMUC_DESKTOP_API__|FKBrowserCore|postMessage\(/);
  assert.match(built.css,/data-fc-stage-mode="orbit"/);
  assert.equal(fs.readFileSync(path.join(root,'visual-only','ymuc-desktop.js'),'utf8'),built.js);
  assert.equal(fs.readFileSync(path.join(root,'ymuc-desktop.css'),'utf8'),built.css);
});

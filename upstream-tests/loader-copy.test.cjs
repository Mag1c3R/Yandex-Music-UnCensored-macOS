'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs');
const os=require('node:os');
const path=require('node:path');
const {prepareCopyEnvironment,lockUpdater}=require('../payload/copy-runtime.cjs');

const tmp=()=>fs.mkdtempSync(path.join(os.tmpdir(),'ymuc-copy-'));

function fixture(t,{unsafeProfile=false,wrongMarker=false,unknownUpdater=false,linkedModData=false}={}){
  const root=tmp();t.after(()=>fs.rmSync(root,{recursive:true,force:true}));
  // A directory stands in for Electron's transparent read-only ASAR filesystem.
  const exe=path.join(root,'YandexMusic.exe');
  const appPath=path.join(root,'resources','app.asar');const moduleDir=path.join(appPath,'ymuc');
  fs.mkdirSync(moduleDir,{recursive:true});fs.writeFileSync(exe,'fixture');
  fs.writeFileSync(path.join(appPath,'package.json'),JSON.stringify({name:'YandexMusic',version:'5.130.1',dependencies:{'electron-updater':'~6.6.2'}}));
  fs.writeFileSync(path.join(appPath,'index.js'),unknownUpdater?'// changed module':"const u=require('electron-updater');u.autoUpdater.checkForUpdates();u.autoUpdater.downloadUpdate();u.autoUpdater.quitAndInstall();");
  fs.writeFileSync(path.join(root,'.ymuc-copy.json'),JSON.stringify({format:1,product:wrongMarker?'wrong':'ymuc-desktop-copy',exe:path.basename(exe),asarSha:'a'.repeat(64),exeSha:'b'.repeat(64),runtimeSha:'c'.repeat(64),mode:'unprotected'}));
  const stock=path.join(root,'stock-profile');fs.mkdirSync(stock);
  fs.writeFileSync(path.join(stock,'credentials'),'untouched');
  const profile=path.join(root,'profile');
  if(unsafeProfile){fs.symlinkSync(stock,profile,'junction');}
  else fs.mkdirSync(profile);
  if(linkedModData) fs.symlinkSync(stock,path.join(profile,'ymuc'),'junction');
  const paths={exe,userData:stock,sessionData:stock,logs:stock,crashDumps:stock,userCache:stock};
  const calls=[];
  const app={
    isReady:()=>false,getAppPath:()=>appPath,getPath:key=>paths[key],setPath:(key,value)=>{calls.push(['path',key,value]);paths[key]=value},
    setAsDefaultProtocolClient:()=>{calls.push(['register']);return true},removeAsDefaultProtocolClient:()=>{calls.push(['remove']);return true},
    setLoginItemSettings:()=>{calls.push(['startup']);},setAppUserModelId:id=>{calls.push(['id',id]);}
  };
  const updaterCalls=[],flags={};
  const updater={
    autoDownload:true,autoInstallOnAppQuit:true,autoRunAppAfterInstall:true,
    checkForUpdates:()=>{updaterCalls.push('check');return Promise.resolve({})},checkForUpdatesAndNotify:()=>{updaterCalls.push('notify');return Promise.resolve({})},
    downloadUpdate:()=>{updaterCalls.push('download');return Promise.resolve(['x'])},quitAndInstall:()=>{updaterCalls.push('install')},netSession:{untouched:true},
  };
  const diagnostics=[];
  const electron={app,shell:{writeShortcutLink:()=>{calls.push(['shortcut']);return true}}};
  const run=()=>prepareCopyEnvironment(electron,{moduleDir,updaterProvider:()=>({autoUpdater:updater}),diagnostic:code=>diagnostics.push(code)});
  return {root,appPath,moduleDir,stock,profile,calls,app,updater,updaterCalls,diagnostics,electron,paths,run};
}

test('copy mode sets owned profile, suppresses registry and updater, preserves stock data',async t=>{
  const f=fixture(t);const result=f.run();
  assert.equal(result.profile,f.profile);
  assert.equal(f.paths.userData,f.profile);assert.equal(f.paths.sessionData,f.profile);
  assert.match(f.paths.logs,/profile[\\/]logs$/);
  assert.match(f.paths.crashDumps,/profile[\\/]Crashpad$/);
  assert.match(f.paths.userCache,/profile[\\/]cache$/);
  assert.equal(fs.readFileSync(path.join(f.stock,'credentials'),'utf8'),'untouched');
  assert.throws(()=>f.app.setPath('userData',f.stock),/COPY_PATH_OVERRIDE/);
  assert.throws(()=>f.app.setPath('sessionData',f.stock),/COPY_PATH_OVERRIDE/);
  f.app.setPath('sessionData',f.profile);
  assert.equal(f.app.setAsDefaultProtocolClient('yandexmusic'),false);
  assert.equal(f.app.removeAsDefaultProtocolClient('yandexmusic'),false);
  f.app.setLoginItemSettings({openAtLogin:true});
  assert.equal(f.electron.shell.writeShortcutLink('shortcut'),false);
  assert.ok(!f.calls.some(c=>['register','remove','startup','shortcut'].includes(c[0])));
  assert.equal(f.updater.autoDownload,false);assert.equal(f.updater.autoInstallOnAppQuit,false);assert.equal(f.updater.autoRunAppAfterInstall,false);
  f.updater.autoRunAppAfterInstall=true;assert.equal(f.updater.autoRunAppAfterInstall,false);
  assert.equal(await f.updater.checkForUpdates(),null);
  assert.equal(await f.updater.checkForUpdatesAndNotify(),null);
  await assert.rejects(f.updater.downloadUpdate(),/COPY_UPDATES_DISABLED/);f.updater.quitAndInstall();
  assert.deepEqual(f.updaterCalls,[]);
  assert.deepEqual(f.updater.netSession,{untouched:true});
  assert.ok(f.diagnostics.includes('copy-updater-locked'));
});

test('copy mode refuses missing/foreign marker, linked profile, and unrecognized stock updater',t=>{
  for(const options of [{wrongMarker:true},{unsafeProfile:true},{unknownUpdater:true},{linkedModData:true}]){
    const f=fixture(t,options);
    assert.throws(()=>f.run(),/COPY_/);
    assert.equal(fs.readFileSync(path.join(f.stock,'credentials'),'utf8'),'untouched');
    assert.deepEqual(f.updaterCalls,[]);
  }
});

test('unknown updater API fails closed',()=>{
  assert.throws(()=>lockUpdater({checkForUpdates(){}}),/COPY_UPDATER_UNSUPPORTED/);
});

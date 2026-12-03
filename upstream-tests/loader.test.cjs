'use strict';

const test=require('node:test');
const assert=require('node:assert/strict');
const {EventEmitter}=require('node:events');
const fs=require('node:fs');
const vm=require('node:vm');
const path=require('node:path');
const os=require('node:os');
const {install,isMusicPage,WORLD,createDiagnosticLog,resolveModStorage}=require('../payload/loader.cjs');

const HOME='music-application://desktop/';
const EXTERNAL='https://passport.yandex.ru/';

const profiles=[];
test.after(()=>{for(const profile of profiles)fs.rmSync(profile,{recursive:true,force:true})});
function harness({binding=true, legacy=false, ready=false}={}){
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ymuc-loader-test-'));profiles.push(profile);
  const app=new EventEmitter();
  Object.assign(app,{isReady:()=>ready,getPath:k=>{assert.equal(k,'userData');return profile}});
  const session=legacy?{
    scripts:['/original/preload.js'],
    getPreloads(){return [...this.scripts]},
    setPreloads(items){this.scripts=items}
  }:{scripts:[],registerPreloadScript(script){this.scripts.push(script)}};
  let check,storagePath,defaultEnabled,registered=0;
  const diagnostics=[];
  const electron={app,session:{defaultSession:session}};
  const bundles={
    buildRendererMainBundle:()=> 'window.mainFixture=true;',
    buildRendererIsolatedBundle:()=> 'window.isolatedFixture=true;',
    buildRendererCSS:()=> '.fixture{color:red}'
  };
  const loader=install({electron,bundles,register:(_e,validator,options)=>{check=validator;storagePath=options.storagePath;defaultEnabled=options.defaultEnabled;registered++},logger:{warn(){}},diagnostic:code=>diagnostics.push(code)});
  if(!ready)app.emit('ready');
  function makeWindow({url=HOME,type='window',isBinding=binding,cssAwait=null,prefs={contextIsolation:true,nodeIntegration:false,webSecurity:true}}={}){
    const wc=new EventEmitter(), calls=[];
    let current=url;
    Object.assign(wc,{
      session,mainFrame:{url},getURL:()=>current,getType:()=>type,isDestroyed:()=>false,getLastWebPreferences:()=>prefs,
      executeJavaScriptInIsolatedWorld:async(world,scripts,gesture)=>{calls.push(['isolated',world,scripts,gesture]);return isBinding},
      executeJavaScript:async(code,gesture)=>{calls.push(['main',code,gesture]);return true},
      insertCSS:async(css,opts)=>{calls.push(['css',css,opts]);return cssAwait||'css-key'},
      removeInsertedCSS:async key=>calls.push(['remove',key]),
    });
    const window={webContents:wc};
    app.emit('browser-window-created',{},window);
    return {wc,calls,event:()=>({sender:wc,senderFrame:wc.mainFrame}),navigate(next,{inPage=false}={}){
      wc.emit('did-start-navigation',{},next,inPage,true);
      current=next;
      if(inPage)wc.mainFrame.url=next;
      else wc.mainFrame={url:next};
    }};
  }
  return {app,session,makeWindow,loader,check:ev=>check(ev),storagePath:()=>storagePath,registerCount:()=>registered,electron,bundles,diagnostics,profile,defaultEnabled:()=>defaultEnabled};
}

const tick=()=>new Promise(resolve=>setImmediate(resolve));

test('allows only known desktop routes, no auth, errors, external hosts, unsafe authorities or file URLs',()=>{
  for(const u of [HOME,'music-application://desktop','music-application://desktop/index.html','music-application://desktop/album/123','music-application://desktop/search?text=test','music-application://desktop/mymusic/playlists','music-application://desktop/settings.html','music-application://desktop/myvibe','music-application://desktop/multivibe.html','music-application://desktop/muzmarket'])assert.equal(isMusicPage(u),true,u);
  for(const u of [EXTERNAL,'https://music.yandex.ru/','music-application://desktop.evil/','music-application://evil@desktop/','music-application://@desktop/','music-application://desktop:80/','music-application://desktop/oauth.html','music-application://desktop/%6fauth.html','music-application://desktop/unavailable.html','music-application://desktop/404','music-application://desktop/main/index.js','music-application://desktop/album/data.js','music-application://desktop/index/foo','file:///app/index.html','about:blank','music-application://desktop//','music-application://desktop/album/%2f..','music-application://desktop/album/../oauth'])assert.equal(isMusicPage(u),false,u);
});

test('registration keeps original preload list and installs exactly once',()=>{
  const h=harness({legacy:true});
  assert.equal(h.registerCount(),1);
  assert.equal(h.storagePath(),path.join(h.profile,'ymuc','settings.json'));
  assert.equal(h.session.scripts.length,2);
  assert.equal(h.session.scripts[0],'/original/preload.js');
  assert.match(h.session.scripts[1],/preload\.cjs$/);
  h.app.emit('session-created',h.session);
  assert.equal(h.session.scripts.length,2);
  const same=install({electron:h.electron,bundles:h.bundles,register(){throw Error('duplicate')}});
  assert.equal(same,h.loader);
});

test('mount only in authorized BrowserWindow, whole-document lifecycle and order',async()=>{
  const h=harness();
  const external=h.makeWindow({url:EXTERNAL});
  external.wc.emit('dom-ready');await tick();
  assert.equal(external.calls.length,0);
  assert.equal(h.check(external.event()),false);
  const embedded=h.makeWindow({type:'webview'});
  embedded.wc.emit('dom-ready');await tick();
  assert.equal(embedded.calls.length,0);
  assert.equal(h.check(embedded.event()),false);
  const valid=h.makeWindow();
  assert.equal(h.check(valid.event()),false);
  valid.wc.emit('dom-ready');await tick();
  assert.deepEqual(valid.calls.map(x=>x[0]),['isolated','main','css']);
  assert.equal(valid.calls[0][1],WORLD);
  assert.equal(valid.calls[0][3],false);
  assert.match(valid.calls[0][2][0].code,/__YMUC_DESKTOP_API__/);
  assert.match(valid.calls[1][1],/music-application:/);
  assert.deepEqual(valid.calls[2][2],{cssOrigin:'user'});
  assert.equal(h.check(valid.event()),true);
  assert.equal(h.check({sender:valid.wc,senderFrame:{url:HOME}}),false);
  valid.wc.emit('dom-ready');await tick();assert.equal(valid.calls.length,3);
  valid.navigate(HOME+'album/123',{inPage:true});assert.equal(h.check(valid.event()),true);
  valid.navigate(EXTERNAL);assert.equal(h.check(valid.event()),false);
  valid.wc.emit('dom-ready');await tick();assert.equal(valid.calls.length,3);
  valid.navigate(HOME);valid.wc.emit('dom-ready');await tick();
  assert.deepEqual(valid.calls.slice(3).map(x=>x[0]),['isolated','main','remove','css']);assert.equal(h.check(valid.event()),true);
  valid.wc.emit('render-process-gone');assert.equal(h.check(valid.event()),false);
  valid.wc.emit('destroyed');assert.equal(h.check(valid.event()),false);
});

test('does not inject main script or CSS without isolated/secure ContextBridge',async()=>{
  const h=harness({binding:false}), win=h.makeWindow();
  win.wc.emit('dom-ready');await tick();
  assert.deepEqual(win.calls.map(x=>x[0]),['isolated']);
  assert.equal(h.check(win.event()),false);
});

test('navigation while isolated bundle runs cannot trigger stale main injection or IPC',async()=>{
  const h=harness(),win=h.makeWindow();
  let resolve;
  win.wc.executeJavaScriptInIsolatedWorld=()=>new Promise(r=>resolve=r);
  win.wc.emit('dom-ready');assert.equal(h.check(win.event()),true);
  win.navigate(EXTERNAL);resolve(true);await tick();
  assert.equal(h.check(win.event()),false);assert.equal(win.calls.length,0);
});

function executePreload({url=HOME,contextIsolated=true,sandboxed=true,isMainFrame=true,top=true}={}){
  const code=fs.readFileSync(path.join(__dirname,'../payload/preload.cjs'),'utf8');
  const exposures=[],calls=[],listeners=new Map();
  const window={};window.top=top?window:{};
  const context={
    URL,window,location:{href:url},
    process:{contextIsolated,sandboxed,isMainFrame},
    require(name){
      assert.equal(name,'electron');
      return {contextBridge:{
        exposeInIsolatedWorld(...args){exposures.push(args)},
        exposeInMainWorld(){assert.fail('preload exposed a bridge in main world')},
      },ipcRenderer:{
        invoke(channel,payload){calls.push([channel,payload]);return Promise.resolve({ok:true})},
        on(channel,fn){listeners.set(channel,fn)},
        removeListener(channel,fn){if(listeners.get(channel)===fn)listeners.delete(channel)}
      }};
    },
  };
  vm.runInNewContext(code,context,{filename:'preload.cjs'});
  return {exposures,calls,listeners};
}
test('session preload limits desktop routes and context-isolated top-level frames',()=>{
  for(const options of [{url:EXTERNAL},{url:HOME+'oauth.html'},{url:'music-application://desktop.evil/'},{contextIsolated:false},{isMainFrame:false},{top:false}])assert.equal(executePreload(options).exposures.length,0);
  assert.equal(executePreload().exposures.length,1);
  // A stock app that already uses an unsandboxed but context-isolated
  // renderer still gets the private bridge; no preference is changed.
  assert.equal(executePreload({sandboxed:false}).exposures.length,1);
});
test('isolated bridge exposes only fixed APIs and never forwards Electron event objects',async()=>{
  const {exposures,calls,listeners}=executePreload();
  const [world,name,api]=exposures[0];
  assert.equal(world,WORLD);assert.equal(name,'__YMUC_DESKTOP_API__');
  assert.deepEqual(Object.keys(api).sort(),['get','onChanged','sendMessage','set','version']);
  assert.equal(api.version,1);
  await api.sendMessage({type:'catalog'});await api.get(['enabled']);await api.set({enabled:true});
  assert.deepEqual(calls.map(x=>x[0]),['ymuc:message','ymuc:get','ymuc:set']);
  let received;
  const off=api.onChanged((...args)=>{received=args});
  const changes={enabled:{oldValue:false,newValue:true}};
  listeners.get('ymuc:changed')({unsafeElectronEvent:true},changes,'local');
  assert.deepEqual(received,[changes,'local']);
  off();assert.equal(listeners.size,0);
});

test('preserves a stock unsandboxed renderer while denying unsafe preferences',async()=>{
  const h=harness();
  const stock={contextIsolation:true,nodeIntegration:false,nodeIntegrationInWorker:true,webSecurity:true,sandbox:false};
  const valid=h.makeWindow({prefs:stock});
  valid.wc.emit('dom-ready');await tick();
  assert.equal(h.check(valid.event()),true);
  assert.deepEqual(valid.wc.getLastWebPreferences(),stock);
  for(const prefs of [null,{...stock,nodeIntegration:true},{...stock,nodeIntegrationInSubFrames:true},{...stock,contextIsolation:false},{...stock,webSecurity:false}]){
    const denied=h.makeWindow({prefs});denied.wc.emit('dom-ready');await tick();
    assert.equal(h.check(denied.event()),false);
    assert.equal(denied.calls.length,0);
  }
});
test('in-document guard refuses navigation-race scripts on a foreign document',async()=>{
  const h=harness(),win=h.makeWindow();
  win.wc.emit('dom-ready');await tick();
  const isolated=win.calls[0][2][0].code;
  const main=win.calls[1][1];
  function run(code,url,api){
    const u=new URL(url),window={};window.top=window;
    if(api)window.__YMUC_DESKTOP_API__={version:1};
    const result=vm.runInNewContext(code,{URL,window,location:{href:url,protocol:u.protocol,hostname:u.hostname,port:u.port}});
    return {result,window};
  }
  assert.equal(run(main,EXTERNAL,true).result,false);
  assert.equal(run(main,HOME+'oauth.html',true).result,false);
  assert.equal(run(isolated,HOME,false).result,false);
  assert.equal(run(isolated,EXTERNAL,true).result,false);
  const ranMain=run(main,HOME,false);
  assert.equal(ranMain.window.mainFixture,true);
  assert.equal(ranMain.result,false,'executed wrapper is not a ready native-player adapter');
  assert.equal(run(isolated,HOME,true).window.isolatedFixture,true);
});

test('5.130.1 My Vibe and Multivibe routes retain the bridge across client-side navigation',async()=>{
  const h=harness(),win=h.makeWindow({url:HOME+'myvibe'});
  win.wc.emit('dom-ready');await tick();
  assert.equal(h.check(win.event()),true);
  win.navigate(HOME+'multivibe',{inPage:true});
  assert.equal(h.check(win.event()),true);
  assert.equal(executePreload({url:HOME+'myvibe'}).exposures.length,1);
});
test('recover when DOM ready precedes the final native frame URL',async()=>{
  const h=harness(),win=h.makeWindow();
  win.wc.mainFrame.url='';
  win.wc.emit('dom-ready');await tick();
  assert.equal(win.calls.length,0);
  win.wc.mainFrame.url=HOME;
  win.wc.emit('did-finish-load');await tick();
  assert.deepEqual(win.calls.map(x=>x[0]),['isolated','main','css']);
  assert.equal(h.check(win.event()),true);
});
test('main player injection failure does not break isolated settings or styles',async()=>{
  const h=harness(),win=h.makeWindow();
  win.wc.executeJavaScript=async()=>{throw new Error('simulated incompatible player')};
  win.wc.emit('dom-ready');await tick();
  assert.deepEqual(win.calls.map(x=>x[0]),['isolated','css']);
  assert.equal(h.check(win.event()),true);
  assert.ok(h.diagnostics.includes('mount-main-failed'));
});
test('diagnostic event log is bounded and contains no arbitrary strings, URLs or user data',t=>{
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'ymuc-log-'));t.after(()=>fs.rmSync(dir,{recursive:true,force:true}));
  const log=createDiagnosticLog(()=>dir);
  log('mount-main-failed');
  log('https://host.example/path?token=SECRET');
  const file=path.join(dir,'ymuc','loader.log');
  const body=fs.readFileSync(file,'utf8');
  assert.match(body,/mount-main-failed/);
  assert.doesNotMatch(body,/SECRET|host\.example|token/);
  fs.writeFileSync(file,'x'.repeat(300000));
  log('mount-isolated-ok');
  assert.match(fs.readFileSync(file,'utf8'),/mount-isolated-ok/);
  assert.ok(fs.statSync(file).size<4096);
  assert.ok(fs.existsSync(file+'.1'));
});

test('direct original mode retains native profile and updater and enables a fresh mod install',()=>{
  const h=harness();
  assert.equal(h.defaultEnabled(),true);
  assert.equal(h.storagePath(),path.join(h.profile,'ymuc','settings.json'));
  assert.ok(h.diagnostics.includes('direct-native-profile'));
  assert.ok(h.diagnostics.includes('direct-vendor-updater-unmodified'));
});
test('mod storage cannot redirect through symlinks or hard links into native profile data',t=>{
  const profile=fs.mkdtempSync(path.join(os.tmpdir(),'ymuc-profile-'));t.after(()=>fs.rmSync(profile,{recursive:true,force:true}));
  const sensitive=path.join(profile,'native-data');fs.mkdirSync(sensitive);
  const credentials=path.join(sensitive,'credentials');fs.writeFileSync(credentials,'private-sentinel');
  const modDir=path.join(profile,'ymuc');
  fs.symlinkSync(sensitive,modDir,'junction');
  assert.throws(()=>resolveModStorage(profile),/MOD_STORAGE_UNSAFE/);
  fs.rmSync(modDir);fs.mkdirSync(modDir);
  const settings=path.join(modDir,'settings.json');
  fs.symlinkSync(credentials,settings);
  assert.throws(()=>resolveModStorage(profile),/MOD_STORAGE_UNSAFE/);
  fs.unlinkSync(settings);
  fs.linkSync(credentials,settings);
  assert.throws(()=>resolveModStorage(profile),/MOD_STORAGE_UNSAFE/);
  fs.unlinkSync(settings);
  assert.equal(resolveModStorage(profile),settings);
  const logFile=path.join(modDir,'loader.log');fs.linkSync(credentials,logFile);
  createDiagnosticLog(()=>profile)('loader-start');
  assert.equal(fs.readFileSync(credentials,'utf8'),'private-sentinel');
});

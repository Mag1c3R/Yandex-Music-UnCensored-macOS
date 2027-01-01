'use strict';
const fs=require('node:fs');
const path=require('node:path');
const {isMusicLocation,canBridge,sameMusicOrigin,createDesktopChrome}=require('./desktop-runtime.cjs');
const {attachPrivateStyles,makePopupNode,installEditableKeyShield}=require('./desktop-settings.cjs');
const {trackIdFromNativeUrl,readDesktopTrackIdentity}=require('./desktop-track.cjs');
const {runRendererComponent,createPlayerMonitor}=require('./desktop-health.cjs');
const {mountYamucNotice,yamucNoticeCSS}=require('./desktop-yamuc.cjs');
const read=name=>fs.readFileSync(path.join(__dirname,'source',name),'utf8');
const readOwn=name=>fs.readFileSync(path.join(__dirname,name),'utf8');
const helper=fn=>fn.toString()+'\n';
const base=[isMusicLocation,canBridge,sameMusicOrigin].map(helper).join('');
const script=name=>'\n;\n'+read(name)+'\n;\n';
function buildRendererCSS(){
  return ['theme.css','wave-decoration.css','native-visual.css'].map(read).join('\n');
}
function buildRendererMainBundle(){
  // Desktop webviews may have a CommonJS global. Force core.js to publish
  // its pure utilities into its page world rather than module.exports.
  return '(()=>{\n"use strict";\n'+base+
    'if(!canBridge(location)||window.__fkBrowserInstalled)return;\n'+
    'const module=undefined;\n'+helper(trackIdFromNativeUrl)+helper(readDesktopTrackIdentity)+script('restore.js')+script('core.js')+script('player.js')+'\n})();';
}
function settingsCSS(){
  // The original popup rules are reused inside a closed shadow root, with
  // only page-size declarations replaced by a scrollable desktop companion.
  return read('popup.css').replace(/^:root\s*\{/m,':host {')
    .replace(/^html, body\s*\{[^}]*\}\s*$/m,'')
    .replace(/^html\s*\{\s*overflow-x:[^}]*\}\s*$/m,'')+
    '\n'+readOwn('desktop-panel.css')+'\n'+readOwn('yandex-style.css');
}
function buildSettings(){
  const markup=read('popup-dom.json');
  return `
    function mountSettings(){
      if(document.getElementById('ymuc-desktop-settings-root')||!document.documentElement)return;
      const host=document.createElement('div');
      // Geometry fallback also works if a particular Electron version cannot
      // adopt a constructed shadow stylesheet.
      for(const [name,value] of Object.entries({position:'fixed',top:'62px',right:'16px','z-index':'2147483647',display:'flex','flex-direction':'column','align-items':'flex-end','pointer-events':'none'}))host.style.setProperty(name,value);
      host.style.setProperty('-webkit-app-region','no-drag','important');
      host.style.setProperty('app-region','no-drag','important');
      host.id='ymuc-desktop-settings-root';
      host.setAttribute('data-fc-owned','desktop-settings');
      const settingsRoot=host.attachShadow({mode:'closed'});
      const keyboardShield=installEditableKeyShield(settingsRoot);
      attachPrivateStyles(settingsRoot,${JSON.stringify(settingsCSS())});
      const toggle=document.createElement('button');
      toggle.id='ymuc-settings-toggle';toggle.type='button';
      toggle.style.setProperty('pointer-events','auto');
      toggle.innerHTML='<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M19.14 12.94c.04-.3.06-.61.06-.94 0-.32-.02-.64-.07-.94l2.03-1.58a.49.49 0 0 0 .12-.61l-1.92-3.32a.49.49 0 0 0-.59-.22l-2.39.96c-.5-.38-1.03-.7-1.62-.94l-.36-2.54a.48.48 0 0 0-.48-.41h-3.84a.47.47 0 0 0-.47.41l-.36 2.54c-.59.24-1.13.57-1.62.94l-2.39-.96a.48.48 0 0 0-.59.22L2.74 8.87a.47.47 0 0 0 .12.61l2.03 1.58c-.05.3-.09.63-.09.94s.02.64.07.94l-2.03 1.58a.49.49 0 0 0-.12.61l1.92 3.32c.12.22.37.29.59.22l2.39-.96c.5.38 1.03.7 1.62.94l.36 2.54c.05.24.24.41.48.41h3.84c.24 0 .44-.17.47-.41l.36-2.54c.59-.24 1.13-.56 1.62-.94l2.39.96c.22.08.47 0 .59-.22l1.92-3.32a.48.48 0 0 0-.12-.61l-2.01-1.58zM12 15.6A3.6 3.6 0 1 1 12 8.4a3.6 3.6 0 0 1 0 7.2z"/></svg><span class="label">UnCensored</span>';toggle.title='Настройки Yandex-Music-UnCensored ('+(/Mac/.test(navigator.platform)?'⌘⇧U':'Ctrl+Shift+U')+')';
      toggle.setAttribute('aria-label','Настройки UnCensored');
      toggle.setAttribute('aria-expanded','false');
      toggle.setAttribute('aria-controls','ymuc-settings-content');
      const content=document.createElement('section');
      content.id='ymuc-settings-content';content.hidden=true;
      content.style.setProperty('pointer-events','auto');
      content.setAttribute('role','region');content.setAttribute('aria-label','Настройки UnCensored');
      content.append(makePopupNode(${markup}));

      // App version and self-update (service/updater.cjs in the main process).
      {const main=content.querySelector('main');const row=document.createElement('div');row.id='ymuc-update-row';
       const label=document.createElement('span');const btn=document.createElement('button');btn.type='button';
       row.append(label,btn);(main||content).append(row);let st=null,poll=0;
       const render=()=>{const s=st||{};
         label.textContent=s.error?s.error:s.stage?s.stage:s.available?'Доступна версия '+s.latest:'Приложение '+(s.version||'—')+(s.checking?' · проверяем…':s.checkedAt?' · последняя версия':'');
         const v=content.querySelector('.version');if(v&&s.version){v.textContent=s.version;v.title=v.ariaLabel='Версия '+s.version}
         btn.textContent=s.available?'Обновить':'Проверить обновления';btn.className=s.available?'primary':'';btn.disabled=!!(s.checking||s.installing)};
       const ask=async type=>{try{st=await chrome.runtime.sendMessage({type})}catch{}render();clearTimeout(poll);
         if(st&&(st.checking||st.installing))poll=setTimeout(()=>ask('app-update-status'),1500)};
       btn.addEventListener('click',()=>ask(st&&st.available?'app-update-install':'app-update-check'));
       settingsRoot.addEventListener('ymuc-settings-open',()=>ask('app-update-status'));render();ask('app-update-status')}
      // Drag the gear anywhere in the window. It stays where it is dropped (distance from
      // the nearer side edge + height share), and the panel opens toward the free space.
      {const KEY='ymuc-gear-position',S=46,M=10,st=host.style;let pos=null;
       try{pos=JSON.parse(localStorage.getItem(KEY)||'null')}catch{}
       const place=(x,y)=>{const W=innerWidth,H=innerHeight;x=Math.min(W-S-M,Math.max(M,x));y=Math.min(H-S-M,Math.max(M,y));
         const right=x+S/2>W/2,low=y+S/2>H/2;
         st.setProperty('--ymuc-left',right?'auto':x+'px');st.setProperty('--ymuc-right',right?(W-x-S)+'px':'auto');
         st.setProperty('--ymuc-top',low?'auto':y+'px');st.setProperty('--ymuc-bottom',low?(H-y-S)+'px':'auto');
         st.setProperty('--ymuc-dir',low?'column-reverse':'column');st.setProperty('--ymuc-align',right?'flex-end':'flex-start');
         st.setProperty('--ymuc-room',Math.max(180,(low?y:H-y-S)-7-M)+'px');return{x,y,right}};
       const restore=()=>{if(pos&&Number.isFinite(pos.d)&&Number.isFinite(pos.fy))
         place(pos.side==='left'?pos.d:innerWidth-S-pos.d,pos.fy*innerHeight)};
       restore();addEventListener('resize',restore);
       let drag=null,moved=false;
       toggle.addEventListener('pointerdown',e=>{if(e.button!==0)return;const r=toggle.getBoundingClientRect();
         const gx=st.getPropertyValue('--ymuc-left')&&st.getPropertyValue('--ymuc-left')!=='auto'?r.left:r.right-S;
         drag={id:e.pointerId,x:e.clientX,y:e.clientY,dx:e.clientX-gx,dy:e.clientY-r.top};moved=false});
       toggle.addEventListener('pointermove',e=>{if(!drag||e.pointerId!==drag.id)return;
         if(!moved&&Math.hypot(e.clientX-drag.x,e.clientY-drag.y)<6)return;
         if(!moved){moved=true;toggle.setAttribute('data-dragging','');try{toggle.setPointerCapture(e.pointerId)}catch{}}
         e.preventDefault();place(e.clientX-drag.dx,e.clientY-drag.dy)});
       const drop=e=>{if(!drag||e.pointerId!==drag.id)return;drag=null;if(!moved)return;toggle.removeAttribute('data-dragging');
         const r=toggle.getBoundingClientRect(),W=innerWidth,right=st.getPropertyValue('--ymuc-right')!=='auto',gx=right?r.right-S:r.left;
         pos={side:right?'right':'left',d:right?W-gx-S:gx,fy:r.top/innerHeight};
         try{localStorage.setItem(KEY,JSON.stringify(pos))}catch{}restore()};
       toggle.addEventListener('pointerup',drop);toggle.addEventListener('pointercancel',drop);
       toggle.addEventListener('click',e=>{if(moved){moved=false;e.preventDefault();e.stopImmediatePropagation()}},true)}
      settingsRoot.append(toggle,content);
      document.documentElement.append(host);
      const settingsVisible=()=>!content.hidden;
      function openSettings(){
        if(settingsVisible())return;
        content.hidden=false;toggle.setAttribute('aria-expanded','true');
        settingsRoot.dispatchEvent(new Event('ymuc-settings-open'));
      }
      function closeSettings(restoreFocus=false){
        if(!settingsVisible())return;
        content.hidden=true;toggle.setAttribute('aria-expanded','false');
        settingsRoot.dispatchEvent(new Event('ymuc-settings-close'));
        if(restoreFocus)toggle.focus({preventScroll:true});
      }
      toggle.addEventListener('click',()=>settingsVisible()?closeSettings():openSettings());
      document.addEventListener('keydown',e=>{
        if(e.isTrusted===true&&e.shiftKey&&!e.altKey&&(e.ctrlKey!==e.metaKey)&&e.code==='KeyU'){
          e.preventDefault();e.stopPropagation();settingsVisible()?closeSettings(true):openSettings();
          if(settingsVisible())toggle.focus({preventScroll:true});
        }
      },true);
      settingsRoot.addEventListener('keydown',e=>{if(e.key==='Escape'&&!keyboardShield.isComposing(e)){e.preventDefault();e.stopPropagation();closeSettings(true)}});
      document.addEventListener('pointerdown',e=>{if(settingsVisible()&&!e.composedPath().includes(host))closeSettings()},true);
      // The application uses a client-side router; keep one owned companion.
      try{new MutationObserver(()=>{if(!host.isConnected&&document.documentElement)document.documentElement.append(host)})
        .observe(document.documentElement,{childList:true})}catch{}
      ${script('popup.js')}
    }
    if(document.documentElement)runRendererComponent(rendererComponents,'settings',mountSettings);else document.addEventListener('DOMContentLoaded',()=>runRendererComponent(rendererComponents,'settings',mountSettings),{once:true});
  `;
}
// macOS only; on Windows the bundle stays as it was.
function buildYamucNotice(){
  if(process.platform!=='darwin')return '';
  return helper(mountYamucNotice)+'runRendererComponent(rendererComponents,"yamuc-notice",()=>mountYamucNotice(globalThis.__YMUC_DESKTOP_API__,'+JSON.stringify(yamucNoticeCSS)+'));\n';
}
function buildRendererIsolatedBundle(){
  // Never run this script in world 0. Only this world receives a narrow IPC
  // adapter; the original bridge's ID-only postMessage remains the sole page
  // interaction for restored audio.
  const source=['search.js','theme.js','wave-decoration.js','stage-visual.js','native-visual.js','audio-router.js'];
  return '(()=>{\n"use strict";\n'+base+
    'if(!isMusicLocation(location)||globalThis.__YMUC_DESKTOP_RENDERER_INSTALLED__)return;\n'+
    'Object.defineProperty(globalThis,"__YMUC_DESKTOP_RENDERER_INSTALLED__",{value:true});\n'+
    helper(createDesktopChrome)+helper(attachPrivateStyles)+helper(makePopupNode)+helper(installEditableKeyShield)+helper(trackIdFromNativeUrl)+helper(runRendererComponent)+helper(createPlayerMonitor)+
    'const chrome=createDesktopChrome(globalThis.__YMUC_DESKTOP_API__,location);\n'+
    'const rendererComponents=Object.create(null), playerMonitor=createPlayerMonitor(location);\n'+
    'if(canBridge(location)){runRendererComponent(rendererComponents,"bridge",()=>{'+script('bridge.js')+'})}else rendererComponents.bridge="origin";\n'+
    source.map(name=>'runRendererComponent(rendererComponents,'+JSON.stringify(name.replace(/\.js$/,''))+',()=>{'+script(name)+'});\n').join('')+buildSettings()+buildYamucNotice()+'\n})();';
}
module.exports={buildRendererMainBundle,buildRendererIsolatedBundle,buildRendererCSS};

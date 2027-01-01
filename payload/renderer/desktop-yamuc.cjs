'use strict';
// macOS only: the card «Вышел YaMUC для macOS» (see ../yamuc-notice.cjs for the main
// process side). bundle.cjs serializes mountYamucNotice into the private renderer world.
// No network, no storage: the main process decides whether this launch has shown it.
const yamucNoticeCSS=`
:host {
  all: initial; position: fixed !important; z-index: 2147483646 !important;
  pointer-events: none !important; color-scheme: dark;
  -webkit-app-region: no-drag !important; app-region: no-drag !important;
}
*, *::before, *::after { box-sizing: border-box; }
.card {
  position: relative; width: min(356px, calc(100vw - 32px)); padding: 14px; pointer-events: auto;
  display: grid; grid-template-columns: 44px minmax(0, 1fr); column-gap: 12px;
  background: #1a1a1a; border: 1px solid rgba(255, 255, 255, .1); border-radius: 18px;
  box-shadow: 0 14px 40px rgba(0, 0, 0, .55); color: #fff;
  font: 13px/1.4 "YS Text", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
  -webkit-font-smoothing: antialiased; user-select: none; cursor: default;
  opacity: 0; transform: translateY(var(--from, 18px)) scale(.98);
  transition: opacity .2s ease-in, transform .24s cubic-bezier(.4, 0, 1, 1);
}
.card[data-on] {
  opacity: 1; transform: none;
  transition: opacity .28s ease-out, transform .46s cubic-bezier(.16, 1, .3, 1);
}
.icon { width: 44px; height: 44px; border-radius: 11px; background: #000; overflow: hidden; }
.icon svg { display: block; width: 100%; height: 100%; }
h2 {
  margin: 1px 30px 4px 0; letter-spacing: -.01em;
  font: 700 16px/1.25 "YSMusic Headline", "YS Text", -apple-system, BlinkMacSystemFont, system-ui, sans-serif;
}
p { margin: 0; color: rgba(255, 255, 255, .68); text-wrap: pretty; }
.actions { display: flex; gap: 8px; margin-top: 12px; }
button { margin: 0; border: 0; font: inherit; color: #fff; cursor: pointer; transition: background .15s ease; }
.actions button { height: 34px; padding: 0 16px; border-radius: 999px; font-weight: 500; background: rgba(255, 255, 255, .08); }
.actions button:hover { background: rgba(255, 255, 255, .14); }
.actions .main { background: #ffe500; color: #000; }
.actions .main:hover { background: #ffee55; }
.close {
  position: absolute; top: 8px; right: 8px; width: 28px; height: 28px; padding: 0; border-radius: 50%;
  display: grid; place-items: center; background: transparent; color: rgba(255, 255, 255, .6);
}
.close:hover { background: rgba(255, 255, 255, .1); color: #fff; }
.close svg { width: 12px; height: 12px; stroke: currentColor; stroke-width: 1.8; stroke-linecap: round; }
button:focus-visible { outline: 2px solid #ffe500; outline-offset: 2px; }
@media (prefers-reduced-motion: reduce) {
  .card, .card[data-on] { transform: none; transition: opacity .15s linear; }
}
`;
function mountYamucNotice(api,css){
  if(typeof api?.yamucNotice!=='function')return;
  const AFTER=4000, LATEST=15000, STAY=15000, STEP=250, GAP=12, SIDE=24;
  const BAR='[data-test-id="PLAYERBAR_DESKTOP"],[data-testid="PLAYERBAR_DESKTOP"],[class*="PlayerBarDesktop_root__"],[class*="PlayerBarDesktopWithBackgroundProgressBar_root__"],[data-test-id="VIBE_PLAYERBAR"],[class*="VibePlayerBar_root__"]';
  const MENU='[class*="NavbarDesktop_root__"]', FULL='[class*="FullscreenPlayerDesktop_root__"]';
  const box=node=>{const r=node?.getBoundingClientRect();return r&&r.width>0&&r.height>0?r:null};
  // Space above the player bar; without a bar, the height it normally has.
  const playerSpace=()=>{
    const tops=[...document.querySelectorAll(BAR)].map(box).filter(r=>r&&r.top>innerHeight*.5&&r.top<innerHeight).map(r=>innerHeight-r.top);
    return Math.max(tops.length?0:96,...tops)+GAP;
  };
  const began=Date.now();
  // Wait for a visible window with the application's own interface in it.
  const wait=setInterval(async()=>{
    const past=Date.now()-began;
    if(past<AFTER||document.hidden||innerWidth<480||innerHeight<400||box(document.querySelector(FULL)))return;
    if(past<LATEST&&!document.querySelector(BAR+','+MENU))return;
    clearInterval(wait);
    let mine=false;try{mine=await api.yamucNotice('claim')===true}catch{}
    if(mine)show();
  },500);
  function show(){
    const host=document.createElement('div');host.id='ymuc-yamuc-notice';
    host.setAttribute('data-fc-owned','yamuc-notice');
    const root=host.attachShadow({mode:'closed'});attachPrivateStyles(root,css);
    const card=document.createElement('section');card.className='card';
    card.setAttribute('role','region');card.setAttribute('aria-label','Новость: вышел YaMUC для macOS');
    card.innerHTML='<div class="icon"><svg viewBox="16 13 84 84" aria-hidden="true"><path fill="#ffe500" d="M56,26 H74 A4,4 0 0 1 78,30 V38 A4,4 0 0 1 74,42 H62 V70 A13,13 0 1 1 52,57.4 V30 A4,4 0 0 1 56,26 Z"/><path fill="#000" transform="rotate(-30 57 47)" d="M8,44.5 H106 V49.5 H8 Z"/></svg></div>'+
      '<div><h2>Вышел YaMUC для macOS</h2><p>Отдельный клиент: волна, автомикс, тексты и база мода в своём окне.<br>Нужны macOS 26 и Apple Silicon.</p>'+
      '<div class="actions"><button type="button" class="main">Скачать</button><button type="button" class="later">Позже</button></div></div>'+
      '<button type="button" class="close" aria-label="Закрыть"><svg viewBox="0 0 12 12" fill="none" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8"/></svg></button>';
    root.append(card);
    const set=(name,value)=>host.style.setProperty(name,value,'important');
    document.documentElement.append(host);
    // Bottom right above the player; another corner if the gear or its panel is there.
    const width=card.offsetWidth,height=card.offsetHeight,gear=box(document.getElementById('ymuc-desktop-settings-root'));
    const corners=[['right','bottom'],['left','bottom'],['right','top'],['left','top']];
    const free=([x,y])=>{
      if(!gear)return true;
      const left=x==='left'?SIDE:innerWidth-SIDE-width,top=y==='top'?SIDE:innerHeight-playerSpace()-height;
      return left>gear.right+GAP||left+width<gear.left-GAP||top>gear.bottom+GAP||top+height<gear.top-GAP;
    };
    const [x,y]=corners.find(free)||corners[1];
    set(x,SIDE+'px');card.style.setProperty('--from',y==='top'?'-18px':'18px');
    const place=()=>set(y,(y==='top'?SIDE:playerSpace())+'px');place();
    let left=STAY,last=Date.now(),closed=false;
    const close=()=>{
      if(closed)return;closed=true;clearInterval(timer);removeEventListener('resize',place);
      card.style.pointerEvents='none';card.removeAttribute('data-on');setTimeout(()=>host.remove(),300);
    };
    const timer=setInterval(()=>{
      const now=Date.now(),step=Math.min(now-last,STEP*2);last=now;
      if(!host.isConnected)document.documentElement.append(host);
      if(box(document.querySelector(FULL)))return close();
      place();
      // The countdown stands while the card is under the pointer, in focus or out of sight.
      if(!document.hidden&&!card.matches(':hover')&&!card.matches(':focus-within')&&(left-=step)<=0)close();
    },STEP);
    addEventListener('resize',place);
    card.querySelector('.main').addEventListener('click',async e=>{
      if(!e.isTrusted)return;
      let opened=false;try{opened=await api.yamucNotice('open')===true}catch{}
      if(opened)close();else card.querySelector('p').textContent='Браузер не открылся. Страница загрузки: github.com/Mag1c3R/YaMUC-macOS';
    });
    for(const name of ['.later','.close'])card.querySelector(name).addEventListener('click',close);
    // Space and Enter on the card's buttons must not reach the player's shortcuts.
    card.addEventListener('keydown',e=>{
      if(e.key==='Escape'){e.stopPropagation();close()}
      else if(e.key===' '||e.key==='Enter')e.stopPropagation();
    });
    card.getBoundingClientRect();card.setAttribute('data-on','');
  }
}
module.exports={mountYamucNotice,yamucNoticeCSS};

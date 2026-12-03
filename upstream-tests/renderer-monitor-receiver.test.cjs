'use strict';
const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm');
const {isMusicLocation,canBridge}=require('../payload/renderer/desktop-runtime.cjs');
const {createPlayerMonitor}=require('../payload/renderer/desktop-health.cjs');

test('default status timers use Window receiver, as required by native Chromium WebIDL',async()=>{
  const context=vm.createContext({URL,location:{href:'music-application://desktop/',origin:'music-application://desktop'},assert});
  const result=await vm.runInContext(`
    (()=>{'use strict';
      globalThis.window=globalThis;
      const handlers=[];
      window.addEventListener=(type,fn)=>{if(type==='message')handlers.push(fn)};
      window.setTimeout=function(fn,ms){if(this!==window)throw Error('Illegal invocation'); assert.equal(ms,1800); return 42};
      window.clearTimeout=function(id){if(this!==window)throw Error('Illegal invocation'); assert.equal(id,42)};
      window.postMessage=(data,origin)=>{
        assert.equal(origin,location.origin);
        const d={channel:data.channel,side:'page',type:'player-status',token:data.token,enabled:true,hooked:1,count:5,hasMedia:true,runtime:true,scans:3};
        handlers.forEach(fn=>fn({source:window,origin,data:d}));
      };
      ${isMusicLocation.toString()}
      ${canBridge.toString()}
      ${createPlayerMonitor.toString()}
      return createPlayerMonitor(location).read();
    })()
  `,context);
  assert.equal(result.state,'ready');
  assert.equal(result.enabled,true);
  assert.equal(result.count,5);
});

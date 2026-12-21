// Live Sesimbra cliff regression in real desktop and Waydroid browsers.
// Commissioned machine identities, bounded read-only provider sessions. One paid start
// per case, read-only application journey, native touch, exact compiled asset.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {_android,chromium,firefox} from 'playwright-core';
import {browserLaunchOptions,inspectBrowserRendering,requireHardwareAcceptance} from './browser-rendering-profile.mjs';
import {unusedLoopbackPort} from './firefox-graphics-probe.mjs';
import {machineCredential,loginMachine,validateLiveImageryBinding} from './live-map-development-session.mjs';
import {waydroidFirefox} from './waydroid-firefox-page.mjs';
import {installGoogleRenderFrameProbe} from '../lib/google-render-frame-probe.mjs';
import {parkDesktopPointer} from './desktop-pointer.mjs';
import {mobileGestureChecks} from './mobile-gesture-checks.mjs';
process.umask(0o077);
const args=Object.fromEntries(Array.from({length:(process.argv.length-2)/2},(_,i)=>[process.argv[2+i*2].slice(2),process.argv[3+i*2]]));
assert(['desktop-chromium','desktop-firefox','waydroid-chromium','waydroid-firefox'].includes(args.browser));assert(['cesium-ion','google-maps'].includes(args.provider));
for(const key of ['output','runtime','credentials'])assert(resolve(args[key])===args[key]);
assert(/^[a-f0-9-]{36}$/u.test(process.env.ROCKDEV_ACCEPTANCE_RUN_ID));
const serial='192.168.240.112:5555',origin='https://rockdev.topomare.de',proxy=process.env.ROCKDEV_DETAIL_PROXY;
await mkdir(args.output,{mode:0o700});const runtime=join(args.runtime,'live-cliff-'+randomUUID());await mkdir(runtime,{mode:0o700});
let browser,context,device,webdriver,page,cdp,restorePointer,granted=false,authenticated=false,stage='launch';
const binding={sessionId:randomUUID(),developmentSessionId:randomUUID()};
const report={browser:args.browser,provider:args.provider,checks:[],navigation:[],passed:false,binding};
const check=(name,value)=>{report.checks.push({name,passed:!!value});console.log(JSON.stringify({check:name,passed:!!value}));assert(value,name);};
// Collect independent camera failures without skipping the rest of a bounded
// provider session. Any failed check still makes the case and process fail.
const cameraCheck=(name,value)=>{report.checks.push({name,passed:!!value});console.log(JSON.stringify({check:name,passed:!!value}));};
async function until(fn,ms=45000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await page.waitForTimeout(150);}throw Error('Timed out: '+stage);}
async function waitNativeRender(){
 if(args.provider!=='google-maps')return;
 await until(()=>page.evaluate(()=>{const frame=document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow;
  const map=frame?.document.querySelector('gmp-map-3d'),state=frame?.__rockdevGoogleDrawProbe?.steady?.(map);return state?.observed&&state.isSteady;}));
}
async function tapControl(selector){
 if(!webdriver){await page.locator(selector).click();return;}
 // Let Android's async scroller settle before native WebDriver activation.
 // Activating during a menu transition can hit the previous control position.
 await page.evaluate(s=>document.querySelector(s)?.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}),selector);
 await page.waitForTimeout(350);
 const point=await page.evaluate(s=>{const e=document.querySelector(s),r=e?.getBoundingClientRect();if(!r)return null;
  const x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
  return x>0&&y>0&&x<innerWidth&&y<innerHeight&&(hit===e||e.contains(hit))?{x,y}:null;},selector);
 assert(point,'Control must be visible and unobscured before native touch');
 const state=await page.evaluate(s=>{const e=document.querySelector(s);window.__mobileControlEvents=[];
  for(const type of ['pointerdown','pointerup','touchstart','touchend','click'])e.addEventListener(type,event=>window.__mobileControlEvents.push({type,trusted:event.isTrusted}),{once:true});
  return {disabled:e.disabled,checked:e.getAttribute('aria-checked')};},selector);
 assert(!state.disabled,'Control must be enabled before native touch');
 await page.locator(selector).click();
 await page.waitForTimeout(300);
 report.controlTaps??=[];report.controlTaps.push({selector,point,before:state,after:await page.evaluate(s=>({checked:document.querySelector(s)?.getAttribute('aria-checked'),events:window.__mobileControlEvents}),selector)});
}
async function post(path,data){return page.evaluate(async({path,data})=>{
 const csrf=document.cookie.split('; ').find(s=>s.startsWith('__Host-topomare-csrf=')||s.startsWith('topomare_csrf='))?.split('=').slice(1).join('=');
 if(!csrf)throw Error('CSRF cookie unavailable');
 const r=await fetch('/api/v2/rockdev/maps/3d/'+path,{method:'POST',headers:{'content-type':'application/json','x-topomare-csrf':decodeURIComponent(csrf)},body:JSON.stringify(data)});
 if(!r.ok)throw Error('Development admission failed');return r.status===204?null:r.json();
},{path,data});}
async function nativeTouch(kind,box){
 if(webdriver){if(kind==='pan')await page.touchscreen.drag(box.x-50,box.y,100,12);else if(kind==='rotation')await page.touchscreen.rotate(box.x,box.y,55);else await page.touchscreen.pinch(box.x,box.y,30,65);return;}
 const count=kind==='pinch'?12:45;
 for(let i=0;i<=count;i++){
  const t=i/count,angle=.6*t,r=kind==='pinch'?30+35*t:55;
  const points=kind==='pan'?[{id:1,x:box.x-50+100*t,y:box.y+12*t}]:[-1,1].map((sign,id)=>({id:id+1,x:box.x+sign*r*Math.cos(kind==='pinch'?0:angle),y:box.y+sign*r*Math.sin(kind==='pinch'?0:angle)}));
  if(i===0&&points.length===2){await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points.slice(0,1)});await page.waitForTimeout(35);}
  await cdp.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:points});await page.waitForTimeout(33);
 }
 await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
}
try{
 if(args.browser==='waydroid-firefox'){webdriver=await waydroidFirefox({binary:join(args.runtime,'geckodriver'),runtime,serial,...(proxy?{proxy:proxy.replace('http://','')}: {})});page=webdriver.page;}
 else if(args.browser==='waydroid-chromium'){
  const ownership=JSON.parse(await readFile(join(args.runtime,'../waydroid-resources.json'),'utf8'));assert(ownership.packagesInitiallyAbsent.includes('org.chromium.chrome'));
  for(const command of [['clear','org.chromium.chrome'],['grant','org.chromium.chrome','android.permission.POST_NOTIFICATIONS']])assert.equal(spawnSync('adb',['-s',serial,'shell','pm',...command]).status,0);
  device=(await _android.devices()).find(d=>d.serial()===serial);assert(device);context=await device.launchBrowser({pkg:'org.chromium.chrome',hasTouch:true,ignoreHTTPSErrors:!!proxy,...(proxy?{proxy:{server:proxy}}:{}),args:['--no-first-run','--disable-fre']});page=await context.newPage();cdp=await context.newCDPSession(page);
 }
 else {
  restorePointer=await parkDesktopPointer(runtime);
  const engine=args.browser.slice(8),firefoxPort=engine==='firefox'?await unusedLoopbackPort():undefined;
  browser=await(engine==='chromium'?chromium:firefox).launch(browserLaunchOptions(engine,{headed:true,software:false,firefoxPort}));
  report.desktopHardware=await inspectBrowserRendering(browser,engine,{headed:true,software:false,firefoxPort});requireHardwareAcceptance(report.desktopHardware);
  context=await browser.newContext({viewport:{width:1440,height:1000},locale:'en-US'});page=await context.newPage();
 }
 stage='machine-login';await loginMachine(page,await machineCredential(args.credentials,'admin'));authenticated=true;check(stage,true);
 stage='exact-build';report.source=await page.evaluate(async({entry,sha256})=>{
  const index=await fetch('/').then(r=>r.text());if(!index.includes('src="'+entry+'"'))throw Error('Wrong compiled entry');
  const bytes=await fetch(entry).then(r=>r.arrayBuffer()),digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
  if(digest!==sha256)throw Error('Wrong compiled bytes');return {entry,sha256:digest};
 },{entry:process.env.ROCKDEV_ACCEPTANCE_ENTRY,sha256:process.env.ROCKDEV_ACCEPTANCE_SHA256});
 const catalog=await page.evaluate(async()=>fetch('/api/v4/rockdev/map-catalog').then(r=>r.json()));report.source.imagery=validateLiveImageryBinding(catalog);
 report.hardware=await page.evaluate(()=>{const c=document.createElement('canvas'),gl=c.getContext('webgl2'),e=gl?.getExtension('WEBGL_debug_renderer_info');const renderer=e?gl.getParameter(e.UNMASKED_RENDERER_WEBGL):null;gl?.getExtension('WEBGL_lose_context')?.loseContext();return {renderer,userAgent:navigator.userAgent,width:innerWidth,height:innerHeight,dpr:devicePixelRatio};});
 check('real-browser-hardware',!!report.hardware.renderer&&!/llvmpipe|swiftshader|softpipe/i.test(report.hardware.renderer));
 stage='grant';const subject=await page.evaluate(async()=>{const r=await fetch('/platform-api/v1/auth/session').then(r=>r.json());return r.user.id;});
 const grant=await post('development-sessions',{requestId:binding.developmentSessionId,subjectId:subject,sessionId:binding.sessionId,credentialKind:'BROWSER_SESSION',maximumStarts:1,expiresAt:new Date(Date.now()+45*60000).toISOString(),purpose:'Live Sesimbra cliff regression '+process.env.ROCKDEV_ACCEPTANCE_RUN_ID+' '+args.browser+' '+args.provider+'; one paid start'});
 assert.equal(grant.developmentSessionId,binding.developmentSessionId);granted=true;
 await writeFile(join(args.output,'provider-grant.json'),JSON.stringify({...binding,provider:args.provider,maximumStarts:1,expiresAt:grant.expiresAt??null},null,2)+'\n');
 await page.evaluate(binding=>{sessionStorage.setItem('rockdev-map-development-session',JSON.stringify(binding));localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'en',theme:'dark'}));},binding);
 stage='view';await page.goto(origin+'/?view=map&map=-9.12147863112218,38.433843267945,17.4,0');
 await page.locator('canvas.maplibregl-canvas').waitFor();
 await page.evaluate(({binding,provider,probe})=>{
  window.__mobileStarts=[];window.__mobileWrites=[];const original=window.fetch;
  window.fetch=function(input,init){const url=new URL(typeof input==='string'?input:input.url,location.href),method=init?.method??input?.method??'GET';
   if(url.origin===location.origin&&!['GET','HEAD','OPTIONS'].includes(method.toUpperCase())){
    if(url.pathname==='/api/v2/rockdev/maps/3d/starts'){
     const body=JSON.parse(init.body);if(window.__mobileStarts.length||body.provider!==provider||body.sessionId!==binding.sessionId||body.developmentSessionId!==binding.developmentSessionId)throw Error('Unexpected provider start');window.__mobileStarts.push(body.requestId);
    // Actor labels and geology use POST to submit bounded read queries.
    }else if(method.toUpperCase()!=='POST'||!['/api/v2/rockdev/maps/3d/observations','/api/v5/rockdev/geology/context','/api/v4/rockdev/actors/labels'].includes(url.pathname)){
     const attempt={method:method.toUpperCase(),path:url.pathname};window.__mobileWrites.push(attempt);
     console.log('Blocked live-case mutation: '+JSON.stringify(attempt));throw Error('Read-only browser case');}
   }return original.apply(window,arguments);
  };window.__mobileRestoreFetch=()=>{window.fetch=original;};
  document.addEventListener('load',event=>{if(event.target instanceof HTMLIFrameElement&&event.target.closest('[data-map-renderer="google-maps"]'))event.target.contentWindow.eval('('+probe+')()');},true);
 },{binding,provider:args.provider,probe:installGoogleRenderFrameProbe.toString()});
 if(!await page.evaluate(()=>document.querySelector('.rockdev-map-legend')?.open))await tapControl('.rockdev-map-legend > summary');
 if(args.provider==='google-maps'){
  stage='development-provider-control';
  await until(()=>page.evaluate(()=>{const input=document.querySelector('[role="combobox"][aria-label="Development renderer"]');
   const select=input?.closest('[data-ui=select]');if(!select)return false;select.setAttribute('data-mobile-renderer','true');return true;}));
  await tapControl('[data-mobile-renderer] [role=combobox]');
  await until(()=>page.evaluate(()=>[...document.querySelectorAll('[data-ui=select-option]')].some(option=>{
   if(option.textContent.trim()!=='Google Maps 3D')return false;
   option.setAttribute('data-google-option','true');return true;
  })));
  await tapControl('[data-google-option]');
 }
 // Selecting a development provider also enables 3D. Do not toggle it off.
 if(!await page.evaluate(()=>document.querySelector('[role="switch"][aria-label="Enable 3D view"]')?.getAttribute('aria-checked')==='true'))
  await tapControl('[role="switch"][aria-label="Enable 3D view"]');
 stage='ready';await until(()=>page.evaluate(provider=>{
  if(provider==='cesium-ion')return ['ready','degraded'].includes(window.__rockdevCesiumDiagnostics?.().phase)&&window.__rockdevCesiumDiagnostics?.().scene?.selectedTiles>0;
  const map=document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow?.document.querySelector('gmp-map-3d');return map?.cameraPosition&&Number.isFinite(map.cameraPosition.altitude);
 },args.provider));
 if(await page.evaluate(()=>document.querySelector('.rockdev-map-legend')?.open))await tapControl('.rockdev-map-legend > summary');
 await page.waitForTimeout(5000);
 await waitNativeRender();
 await page.evaluate(provider=>{
  let v,map,w=window;if(provider==='cesium-ion'){
   const h=document.querySelector('.cesium-map-host'),c=h.querySelector('canvas');let f=h[Object.keys(h).find(k=>k.startsWith('__reactFiber'))];for(;f&&!v;f=f.return)for(let h=f.memoizedState;h&&typeof h==='object';h=h.next){const value=h.memoizedState?.current;if(value?.scene?.canvas===c&&value.isDestroyed)v=value;}
  }else{w=document.querySelector('[data-map-renderer="google-maps"] iframe').contentWindow;map=w.document.querySelector('gmp-map-3d');if(!w.__rockdevGoogleDrawProbe)throw Error('Preload draw observation missing');}
  const point=p=>({x:p.x,y:p.y,z:p.z});
  const native=()=>v?{position:point(v.camera.positionWC),heading:v.camera.heading,pitch:v.camera.pitch}:{position:{x:map.cameraPosition.lng*111320*Math.cos(map.cameraPosition.lat*Math.PI/180),y:map.cameraPosition.lat*111320,z:map.cameraPosition.altitude},heading:map.heading,pitch:90-map.tilt,range:map.range};
  const original=v?{destination:point(v.camera.positionWC),orientation:{direction:point(v.camera.directionWC),up:point(v.camera.upWC)}}:{center:{lng:map.center.lng,lat:map.center.lat,altitude:map.center.altitude??0},range:map.range,heading:map.heading,tilt:map.tilt,roll:map.roll};
  const element=v?v.canvas:map,offset=v?{x:0,y:0}:document.querySelector('[data-map-renderer="google-maps"] iframe').getBoundingClientRect();
  window.__mobileDetail={v,map,native,original,
   box:()=>{const r=element.getBoundingClientRect();return {x:r.x+offset.x+r.width*.55,y:r.y+offset.y+r.height*.48};},
   restore:()=>{if(v){v.camera.setView(original);v.scene.requestRender();}else{map.stopCameraAnimation();Object.assign(map,original);}},
   start:()=>{let last,down=false,moves=0,untrusted=0,intervals=[],draws=0;const before=native();
    const begin=()=>{down=true;last=undefined;},end=()=>{down=false;},move=e=>{if(down){moves++;if(!e.isTrusted)untrusted++;}};
    element.addEventListener('pointerdown',begin,true);element.addEventListener('pointermove',move,true);w.addEventListener('pointerup',end,true);
    const frame=()=>{if(!down)return;const now=w.performance.now();if(last!==undefined)intervals.push(now-last);last=now;draws++;};
    const stop=v?v.scene.postRender.addEventListener(frame):(()=>{w.__rockdevGoogleDrawProbe.start(map,frame);return()=>w.__rockdevGoogleDrawProbe.stop();})();
    window.__mobileDetail.finish=()=>{stop();element.removeEventListener('pointerdown',begin,true);element.removeEventListener('pointermove',move,true);w.removeEventListener('pointerup',end,true);const sorted=intervals.sort((a,b)=>a-b),after=native();return {before,after,moves,untrusted,frames:draws,medianFrameMs:sorted[Math.floor(sorted.length*.5)],p95FrameMs:sorted[Math.floor(sorted.length*.95)],maxFrameMs:sorted.at(-1)};};
   }};
 },args.provider);
 check('native-map-ready',true);report.settled=await page.evaluate(()=>({camera:window.__mobileDetail.native(),diagnostics:window.__rockdevCesiumDiagnostics?.()}));await page.screenshot({path:join(args.output,'settled.png')});
 if(args.gestures!=='1'){
 stage='close-cliff-camera';
 await page.evaluate(provider=>{
  const {v,map}=window.__mobileDetail;
  if(v){v.camera.setView({orientation:{heading:0,pitch:-Math.PI/12,roll:0}});}
  else map.tilt=75;
  const url=new URL(location.href);url.searchParams.set('map','-9.12147863112218,38.433843267945,20.5,0');
  history.pushState(null,'',url);dispatchEvent(new PopStateEvent('popstate'));
 },args.provider);
 await page.waitForTimeout(6000);await waitNativeRender();
 if(args.provider==='google-maps'){
  report.closeCamera=await page.evaluate(()=>{const m=window.__mobileDetail.map;return {range:m.range,tilt:m.tilt,
   center:{lat:m.center.lat,lng:m.center.lng,altitude:m.center.altitude},zoom:Number(new URL(location.href).searchParams.get('map')?.split(',')[2])};});
  check('terrain-resolution-keeps-requested-zoom',Math.abs(report.closeCamera.zoom-20.5)<.05&&report.closeCamera.range>1);
 }
 }
 if(args.gestures==='1'){
  assert(args.browser.startsWith('waydroid'));
  await page.evaluate(()=>window.__mobileDetail.restore());await page.waitForTimeout(2000);
  report.mobileGestures=await mobileGestureChecks({page,cdp,webdriver,output:args.output});
  check('one-provider-start',await page.evaluate(()=>window.__mobileStarts.length===1));
  check('no-domain-writes',await page.evaluate(()=>window.__mobileWrites.length===0));
  report.passed=report.mobileGestures.passed;if(!report.passed)process.exitCode=1;
 }else{
 // Headed desktop cases must own the foreground tab before held gestures.
 // A background-window blur correctly cancels the application's orbit.
 if(args.browser.startsWith('desktop'))await page.bringToFront();
 await page.evaluate(()=>{
  const {v,map}=window.__mobileDetail,element=v?v.canvas:map,w=element.ownerDocument.defaultView;
  const t={frames:[],inputs:0,untrusted:0,armed:false,held:false,events:[]};
  const pose=()=>v?{position:[v.camera.positionWC.x,v.camera.positionWC.y,v.camera.positionWC.z],direction:[v.camera.directionWC.x,v.camera.directionWC.y,v.camera.directionWC.z],pitch:v.camera.pitch}:
   {position:[map.cameraPosition.lng*87000,map.cameraPosition.lat*111320,map.cameraPosition.altitude],direction:[Math.sin(map.tilt*Math.PI/180)*Math.sin(map.heading*Math.PI/180),Math.sin(map.tilt*Math.PI/180)*Math.cos(map.heading*Math.PI/180),-Math.cos(map.tilt*Math.PI/180)],pitch:(map.tilt-90)*Math.PI/180,range:map.range};
  const event=e=>{
   if(e.type==='pointermove'&&(!t.held||e.buttons))return;
   if(e.type==='pointerdown')t.held=true;
   if(e.type==='pointerup'||e.type==='pointercancel')t.held=false;
   if(t.events.length<100)t.events.push({type:e.type,at:w.performance.now(),buttons:e.buttons,shift:e.shiftKey,ctrl:e.ctrlKey,
    pointerId:e.pointerId,trusted:e.isTrusted,x:e.clientX,y:e.clientY,screenX:e.screenX,screenY:e.screenY,target:e.target?.tagName,
    connected:element.isConnected,captured:e.pointerId===undefined?null:element.hasPointerCapture(e.pointerId),focused:w.document.hasFocus()});};
  for(const type of ['pointerdown','pointermove','pointerup','pointercancel','gotpointercapture','lostpointercapture'])element.ownerDocument.addEventListener(type,event,true);
  w.addEventListener('blur',event);w.addEventListener('focus',event);
  const down=e=>{if(!e.composedPath().includes(element))return;t.armed=true;t.inputs++;if(!e.isTrusted)t.untrusted++;};
  const move=e=>{if(e.buttons&&e.composedPath().includes(element)){t.inputs++;if(!e.isTrusted)t.untrusted++;}};
  element.ownerDocument.addEventListener('pointerdown',down,true);element.ownerDocument.addEventListener('pointermove',move,true);
  let running=true;const frame=()=>{if(t.armed){t.frames.push(pose());if(t.frames.length>20000)throw Error('Camera trace bound exceeded');}if(running)w.requestAnimationFrame(frame);};w.requestAnimationFrame(frame);
  window.__cliffLive={pose,box:()=>{const offset=v?{x:0,y:0}:document.querySelector('[data-map-renderer="google-maps"] iframe').getBoundingClientRect(),r=element.getBoundingClientRect();return{x:r.x+offset.x,y:r.y+offset.y,width:r.width,height:r.height};},
   finish:()=>{running=false;element.ownerDocument.removeEventListener('pointerdown',down,true);element.ownerDocument.removeEventListener('pointermove',move,true);
    for(const type of ['pointerdown','pointermove','pointerup','pointercancel','gotpointercapture','lostpointercapture'])element.ownerDocument.removeEventListener(type,event,true);
    w.removeEventListener('blur',event);w.removeEventListener('focus',event);return t;}};
 });
 const box=await page.evaluate(()=>window.__cliffLive.box()),legs=[];report.gestureBox=box;
 if(args.browser.startsWith('desktop')){
  for(const modifier of args.provider==='cesium-ion'?['Control']:['Control','Shift']){
   stage='native-'+modifier.toLowerCase()+'-left-cliff-rotation';
   await page.keyboard.down(modifier);await page.mouse.move(box.x+box.width*.5,box.y+box.height*.55);await page.mouse.down({button:'left'});
   for(const [x,y] of [[.7,.4],[.3,.75],[.7,.25],[.5,.55]])await page.mouse.move(box.x+box.width*x,box.y+box.height*y,{steps:180});
   const swings=[];
   for(const y of [.08,.92,.08,.92]){const before=await page.evaluate(()=>window.__cliffLive.pose().pitch);await page.mouse.move(box.x+box.width*.5,box.y+box.height*y,{steps:180});await page.waitForTimeout(100);swings.push((await page.evaluate(()=>window.__cliffLive.pose().pitch))-before);}
   await page.mouse.up({button:'left'});await page.keyboard.up(modifier);legs.push({modifier,swings});
   console.log(JSON.stringify({stage,swings}));
   // Google Ctrl is SDK free-look: its eye stays fixed and its available
   // pitch depends on the target. Shift is the orbit gesture whose full
   // tilt range and immediate limit reversal we control. Both gestures
   // still undergo the position/orientation continuity checks below.
   if(args.provider==='cesium-ion'||modifier==='Shift'){
    const useful=swings.filter(n=>Math.abs(n)>.2);assert(useful.length>=3&&useful.slice(1).every((n,i)=>n*useful[i]<0),'Tilt reversal stopped responding: '+JSON.stringify(swings));
   }
  }
 }else{
  stage='native-touch-cliff-rotation';
  await nativeTouch('rotation',{x:box.x+box.width*.5,y:box.y+box.height*.55});
  const x=box.x+box.width*.5,radius=45;
  for(const sign of [-1,1,-1,1]){
   const before=await page.evaluate(()=>window.__cliffLive.pose().pitch);
   // Sky fallback is native free-look and has a lower tilt gain than orbit.
   // Exercise enough complete strokes to reach both limits in either path.
   for(let sweep=0;sweep<8;sweep++){
    const y=box.y+box.height*(sign<0?.85:.15),dy=sign*box.height*.7;
    if(webdriver)await page.touchscreen.tilt(x,y,dy,radius);
    else{
     const points=t=>[-1,1].map((side,id)=>({id,x:x+side*radius,y:y+dy*t,radiusX:2,radiusY:2,force:1}));
     await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(0).slice(0,1)});await page.waitForTimeout(35);
     await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(0)});
     for(let i=1;i<=90;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(i/90)});await page.waitForTimeout(17);}
     await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }
   }
   legs.push({sign,delta:(await page.evaluate(()=>window.__cliffLive.pose().pitch))-before});
  }
  const useful=legs.map(leg=>leg.delta).filter(delta=>Math.abs(delta)>.2);
  assert(useful.length>=3&&useful.slice(1).every((delta,i)=>delta*useful[i]<0),'Touch tilt reversal stopped responding: '+JSON.stringify(legs));
 }
 await page.waitForTimeout(1000);const trace=await page.evaluate(()=>window.__cliffLive.finish());
 await writeFile(join(args.output,'camera-trace.json'),JSON.stringify(trace));
 const f=trace.frames,steps=f.slice(1).map((b,i)=>Math.hypot(...b.position.map((n,j)=>n-f[i].position[j]))),angles=f.slice(1).map((b,i)=>Math.acos(Math.max(-1,Math.min(1,b.direction.reduce((n,v,j)=>n+v*f[i].direction[j],0))))*180/Math.PI);
 report.cliff={frames:f.length,trustedInputs:trace.inputs,untrusted:trace.untrusted,maxPositionStepMetres:Math.max(...steps),maxDirectionStepDegrees:Math.max(...angles),pitchRange:Math.max(...f.map(v=>v.pitch))-Math.min(...f.map(v=>v.pitch)),legs};
 check('trusted-cliff-input',trace.inputs>30&&trace.untrusted===0&&f.length>30);
 cameraCheck('no-cliff-teleport',report.cliff.maxPositionStepMetres<8&&report.cliff.maxDirectionStepDegrees<12);
 cameraCheck('tilt-range-preserved',report.cliff.pitchRange>1);
 if(args.provider==='cesium-ion')check('collision-still-enabled',await page.evaluate(()=>window.__mobileDetail.v.scene.screenSpaceCameraController.enableCollisionDetection));
 else cameraCheck('range-never-collapsed',f.every(v=>v.range>1));
 await page.screenshot({path:join(args.output,'cliff-after-limits.png')});
 if(args.provider==='google-maps'&&args.browser.startsWith('waydroid')){
  stage='native-touch-zoom-and-pan';
  const point={x:box.x+box.width*.5,y:box.y+box.height*.55};
  const before=await page.evaluate(()=>window.__mobileDetail.native());
  await nativeTouch('pinch',point);await page.waitForTimeout(600);
  const pinched=await page.evaluate(()=>window.__mobileDetail.native());
  check('native-pinch-preserved',pinched.range>1&&pinched.range<before.range*.95);
  await nativeTouch('pan',point);await page.waitForTimeout(600);
  const panned=await page.evaluate(()=>window.__mobileDetail.native());
  check('native-one-finger-pan-preserved',Math.hypot(panned.position.x-pinched.position.x,panned.position.y-pinched.position.y)>.1);
  report.touchNavigation={before,pinched,panned};
  // The preceding pan can leave the target over water, where the provider has
  // no pickable mesh. Check a real tap on loaded inland geometry instead.
  stage='native-touch-ground-picking';
  await page.evaluate(()=>{
   window.__mobileDetail.map.tilt=0;
   const u=new URL(location.href);u.searchParams.set('map','-9.121,38.4345,19,0');
   history.pushState(null,'',u);dispatchEvent(new PopStateEvent('popstate'));
  });
  await page.waitForTimeout(5000);await waitNativeRender();
  await page.screenshot({path:join(args.output,'native-tap-ground-before.png')});
  await page.evaluate(()=>{
   window.__nativeMapTaps=[];
   window.__mobileDetail.map.addEventListener('gmp-click',e=>window.__nativeMapTaps.push({type:e.type,target:e.target?.tagName}),{capture:true});
  });
  if(webdriver)await page.touchscreen.tap(point.x,point.y);
  else{await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{id:1,...point,radiusX:2,radiusY:2,force:1}]});await page.waitForTimeout(70);await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});}
  await page.waitForTimeout(600);report.nativeMapTaps=await page.evaluate(()=>window.__nativeMapTaps);
  check('native-map-tap-preserved',report.nativeMapTaps.length===1);
 }
 if(args.browser.startsWith('waydroid')){
  stage='practical-mobile-gestures';await page.evaluate(()=>window.__mobileDetail.restore());await page.waitForTimeout(2000);
  report.mobileGestures=await mobileGestureChecks({page,cdp,webdriver,output:args.output});
  cameraCheck(stage,report.mobileGestures.passed);
 }
 stage='native-via-ferrata-overlay';
 // A separate, explicitly tagged OSM way near Sesimbra (942931968). The
 // pictured difficult hiking path is not used as a ferrata fixture.
 await page.evaluate(()=>{const u=new URL(location.href);u.searchParams.set('map','-9.1348285,38.43019815,18,0');history.pushState(null,'',u);dispatchEvent(new PopStateEvent('popstate'));});
 await page.waitForTimeout(5000);await waitNativeRender();
 const nativeFerratas=()=>page.evaluate(provider=>{
  if(provider==='google-maps'){
   const frame=document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow;
   return [...(frame?.document.querySelectorAll('[aria-label^="OSM via ferrata:"]')??[])].map(e=>({label:e.getAttribute('aria-label'),color:e.strokeColor,width:e.strokeWidth}));
  }
  const v=window.__mobileDetail.v,lines=[];
  for(let i=0;i<v.dataSources.length;i++)for(const e of v.dataSources.get(i).entities.values){
   if(!e.id.startsWith('osm:')||!e.polyline||e.id.endsWith(':casing'))continue;
   const color=e.polyline.material?.getValue(v.clock.currentTime)?.color?.toCssHexString();
   if(color==='#a344c9')lines.push({id:e.id,color,width:e.polyline.width?.getValue(v.clock.currentTime)});
  }return lines;
 },args.provider);
 await until(async()=>{const lines=await nativeFerratas();return lines.some(e=>e.color?.toLowerCase()==='#a344c9'&&e.width===3);});
 report.ferratas=await nativeFerratas();check(stage,true);await page.screenshot({path:join(args.output,'native-via-ferrata.png')});
 stage='open-existing-container-through-search';
 const search='input[aria-label="Search Rockdev places, towns, beaches and points of interest"]';
 if(!await page.locator(search).isVisible())await tapControl('button[aria-label="Open search"]');
 await page.locator(search).fill('Praia da Califórnia e Cabo de Ares');
 await until(()=>page.evaluate(()=>{const b=[...document.querySelectorAll('section[aria-label="Place search results"] button')].find(e=>e.textContent.trim()==='Praia da Califórnia e Cabo de Ares');if(!b)return false;b.setAttribute('data-live-container-result','true');return true;}));
 await tapControl('[data-live-container-result]');
 await until(()=>page.evaluate(()=>{const u=new URL(location.href),zoom=Number(u.searchParams.get('map')?.split(',')[2]);return !!u.searchParams.get('place')&&Number.isFinite(zoom)&&zoom<=14.84809+.1;}));
 await page.waitForTimeout(1500);
 report.container=await page.evaluate(()=>{const u=new URL(location.href);return {place:u.searchParams.get('place'),map:u.searchParams.get('map'),zoom:Number(u.searchParams.get('map')?.split(',')[2])};});
 check('container-opening-keeps-area-zoom-limit',report.container.zoom<=14.84809+.1);
 await page.screenshot({path:join(args.output,'opened-container.png')});
 check('one-provider-start',await page.evaluate(()=>window.__mobileStarts.length===1));check('no-domain-writes',await page.evaluate(()=>window.__mobileWrites.length===0));
 await page.screenshot({path:join(args.output,'after-gestures.png')});report.passed=report.checks.every(c=>c.passed);
 if(!report.passed)process.exitCode=1;
 }
}catch(error){report.stage=stage;report.error=stage==='machine-login'?'Machine login failed':String(error.stack).replace(/https?:\/\/[^\s"']+/g,'[URL]').slice(0,2000);process.exitCode=1;if(authenticated){
 const trace=await page?.evaluate(()=>window.__cliffLive?.finish()).catch(()=>null);
 if(trace)await writeFile(join(args.output,'failed-camera-trace.json'),JSON.stringify(trace));
 report.failureState=await page?.evaluate(()=>({online:navigator.onLine,enabled3d:document.querySelector('[role="switch"][aria-label="Enable 3D view"]')?.getAttribute('aria-checked'),cesium:window.__rockdevCesiumDiagnostics?.(),googleMounted:!!document.querySelector('[data-map-renderer="google-maps"] iframe')})).catch(()=>null);
 await page?.screenshot({path:join(args.output,'failure.png')}).catch(()=>{});
}}
finally{
 report.blockedWrites=await page?.evaluate(()=>window.__mobileWrites??[]).catch(()=>[]);
 report.providerStarts=granted?await page?.evaluate(()=>window.__mobileStarts?.length??null).catch(()=>null):0;
 if(granted)try{await page.evaluate(()=>window.__mobileRestoreFetch?.());await post('development-sessions/revoke',{developmentSessionId:binding.developmentSessionId});report.revoked=true;}catch{report.revoked=false;process.exitCode=1;}
 await cdp?.detach().catch(()=>{});await context?.close().catch(()=>{});await browser?.close().catch(()=>{});await webdriver?.close().catch(()=>{});await device?.close().catch(()=>{});
 if(restorePointer)try{report.desktopPointer=await restorePointer();}catch(error){report.pointerRestoreError=String(error.message);report.passed=false;process.exitCode=1;}
 await rm(runtime,{recursive:true,force:true});report.runtimeRemoved=true;
 await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({passed:report.passed,stage:report.stage,error:report.error}));
}
process.exit(process.exitCode??0);

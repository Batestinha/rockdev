// Real Waydroid browsers and commissioned machine identities. One paid start
// per case, read-only application journey, native touch, exact compiled asset.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {spawnSync} from 'node:child_process';
import {randomUUID} from 'node:crypto';
import {_android} from 'playwright-core';
import {machineCredential,loginMachine,validateLiveImageryBinding} from './live-map-development-session.mjs';
import {waydroidFirefox} from './waydroid-firefox-page.mjs';
import {installGoogleRenderFrameProbe} from '../lib/google-render-frame-probe.mjs';
process.umask(0o077);
const args=Object.fromEntries(Array.from({length:(process.argv.length-2)/2},(_,i)=>[process.argv[2+i*2].slice(2),process.argv[3+i*2]]));
assert(['waydroid-chromium','waydroid-firefox'].includes(args.browser));assert(['cesium-ion','google-maps'].includes(args.provider));
for(const key of ['output','runtime','credentials'])assert(resolve(args[key])===args[key]);
assert(/^[a-f0-9-]{36}$/u.test(process.env.ROCKDEV_ACCEPTANCE_RUN_ID));
const serial='192.168.240.112:5555',origin='https://rockdev.topomare.de',proxy=process.env.ROCKDEV_DETAIL_PROXY;
await mkdir(args.output,{mode:0o700});const runtime=join(args.runtime,'mobile-detail-'+randomUUID());await mkdir(runtime,{mode:0o700});
let context,device,webdriver,page,cdp,granted=false,authenticated=false,stage='launch';
const binding={sessionId:randomUUID(),developmentSessionId:randomUUID()};
const report={browser:args.browser,provider:args.provider,checks:[],navigation:[],passed:false,binding};
const check=(name,value)=>{assert(value,name);report.checks.push({name,passed:true});console.log(JSON.stringify({check:name,passed:true}));};
async function until(fn,ms=45000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await page.waitForTimeout(150);}throw Error('Timed out: '+stage);}
async function waitNativeRender(){
 if(args.provider!=='google-maps')return;
 await until(()=>page.evaluate(()=>{const frame=document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow;
  const map=frame?.document.querySelector('gmp-map-3d'),state=frame?.__rockdevGoogleDrawProbe?.steady?.(map);return state?.observed&&state.isSteady;}));
}
async function tapControl(selector){
 if(!webdriver){await page.locator(selector).click();return;}
 // Let Android's async scroller settle before a trusted touch. WebDriver's
 // element click can otherwise hit the previous position inside the legend.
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
 await page.touchscreen.tap(point.x,point.y);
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
  await cdp.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:points});await page.waitForTimeout(33);
 }
 await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
}
try{
 if(args.browser==='waydroid-firefox'){webdriver=await waydroidFirefox({binary:join(args.runtime,'geckodriver'),runtime,serial,...(proxy?{proxy:proxy.replace('http://','')}: {})});page=webdriver.page;}
 else{
  const ownership=JSON.parse(await readFile(join(args.runtime,'../waydroid-resources.json'),'utf8'));assert(ownership.packagesInitiallyAbsent.includes('org.chromium.chrome'));
  for(const command of [['clear','org.chromium.chrome'],['grant','org.chromium.chrome','android.permission.POST_NOTIFICATIONS']])assert.equal(spawnSync('adb',['-s',serial,'shell','pm',...command]).status,0);
  device=(await _android.devices()).find(d=>d.serial()===serial);assert(device);context=await device.launchBrowser({pkg:'org.chromium.chrome',hasTouch:true,ignoreHTTPSErrors:!!proxy,...(proxy?{proxy:{server:proxy}}:{}),args:['--no-first-run','--disable-fre']});page=await context.newPage();cdp=await context.newCDPSession(page);
 }
 stage='machine-login';await loginMachine(page,await machineCredential(args.credentials,'admin'));authenticated=true;check(stage,true);
 stage='exact-build';report.source=await page.evaluate(async({entry,sha256})=>{
  const index=await fetch('/').then(r=>r.text());if(!index.includes('src="'+entry+'"'))throw Error('Wrong compiled entry');
  const bytes=await fetch(entry).then(r=>r.arrayBuffer()),digest=[...new Uint8Array(await crypto.subtle.digest('SHA-256',bytes))].map(n=>n.toString(16).padStart(2,'0')).join('');
  if(digest!==sha256)throw Error('Wrong compiled bytes');return {entry,sha256:digest};
 },{entry:process.env.ROCKDEV_ACCEPTANCE_ENTRY,sha256:process.env.ROCKDEV_ACCEPTANCE_SHA256});
 const catalog=await page.evaluate(async()=>fetch('/api/v4/rockdev/map-catalog').then(r=>r.json()));report.source.imagery=validateLiveImageryBinding(catalog);
 report.hardware=await page.evaluate(()=>{const c=document.createElement('canvas'),gl=c.getContext('webgl2'),e=gl?.getExtension('WEBGL_debug_renderer_info');const renderer=e?gl.getParameter(e.UNMASKED_RENDERER_WEBGL):null;gl?.getExtension('WEBGL_lose_context')?.loseContext();return {renderer,userAgent:navigator.userAgent,width:innerWidth,height:innerHeight,dpr:devicePixelRatio};});
 check('real-android-hardware',/Android/.test(report.hardware.userAgent)&&!!report.hardware.renderer&&!/llvmpipe|swiftshader|softpipe/i.test(report.hardware.renderer));
 stage='grant';const subject=await page.evaluate(async()=>{const r=await fetch('/platform-api/v1/auth/session').then(r=>r.json());return r.user.id;});
 const grant=await post('development-sessions',{requestId:binding.developmentSessionId,subjectId:subject,sessionId:binding.sessionId,credentialKind:'BROWSER_SESSION',maximumStarts:1,expiresAt:new Date(Date.now()+45*60000).toISOString(),purpose:'Live mobile detail '+process.env.ROCKDEV_ACCEPTANCE_RUN_ID+' '+args.browser+' '+args.provider+'; one paid start'});
 assert.equal(grant.developmentSessionId,binding.developmentSessionId);granted=true;
 await page.evaluate(binding=>{sessionStorage.setItem('rockdev-map-development-session',JSON.stringify(binding));localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'en',theme:'dark'}));},binding);
 stage='view';await page.goto(origin+'/?view=map&map=-9.1292,38.434,19,0');
 await page.locator('canvas.maplibregl-canvas').waitFor();
 await page.evaluate(({binding,provider,probe})=>{
  window.__mobileStarts=[];window.__mobileWrites=[];const original=window.fetch;
  window.fetch=function(input,init){const url=new URL(typeof input==='string'?input:input.url,location.href),method=init?.method??input?.method??'GET';
   if(url.origin===location.origin&&!['GET','HEAD','OPTIONS'].includes(method.toUpperCase())){
    if(url.pathname==='/api/v2/rockdev/maps/3d/starts'){
     const body=JSON.parse(init.body);if(window.__mobileStarts.length||body.provider!==provider||body.sessionId!==binding.sessionId||body.developmentSessionId!==binding.developmentSessionId)throw Error('Unexpected provider start');window.__mobileStarts.push(body.requestId);
    }else if(!['/api/v2/rockdev/maps/3d/observations','/api/v5/rockdev/geology/context'].includes(url.pathname)){window.__mobileWrites.push(url.pathname);throw Error('Read-only browser case');}
   }return original.apply(window,arguments);
  };window.__mobileRestoreFetch=()=>{window.fetch=original;};
  document.addEventListener('load',event=>{if(event.target instanceof HTMLIFrameElement&&event.target.closest('[data-map-renderer="google-maps"]'))event.target.contentWindow.eval('('+probe+')()');},true);
 },{binding,provider:args.provider,probe:installGoogleRenderFrameProbe.toString()});
 await tapControl('.rockdev-map-legend > summary');
 if(args.provider==='google-maps'){
  await page.evaluate(()=>{const input=document.querySelector('[role="combobox"][aria-label="Development renderer"]');input?.closest('[data-ui=select]')?.setAttribute('data-mobile-renderer','true');});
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
 stage='movement';
 for(const gesture of ['pan','rotation'])for(let round=0;round<3;round++){
  await page.evaluate(()=>window.__mobileDetail.restore());await page.waitForTimeout(900);await waitNativeRender();const box=await page.evaluate(()=>window.__mobileDetail.box());await page.evaluate(()=>window.__mobileDetail.start());await nativeTouch(gesture,box);
  const m=await page.evaluate(()=>window.__mobileDetail.finish());assert(m.moves>10&&m.untrusted===0&&m.frames>10&&Number.isFinite(m.p95FrameMs));
  const movement=Math.hypot(...['x','y','z'].map(k=>m.after.position[k]-m.before.position[k]));assert(movement>1);report.navigation.push({gesture,round,...m,movement});
 }
 stage='pinch';await page.evaluate(()=>window.__mobileDetail.restore());await page.waitForTimeout(1000);await waitNativeRender();const before=await page.evaluate(()=>window.__mobileDetail.native());await nativeTouch('pinch',await page.evaluate(()=>window.__mobileDetail.box()));await page.waitForTimeout(1000);const after=await page.evaluate(()=>window.__mobileDetail.native());
 check('native-pinch-moves-camera',Math.hypot(...['x','y','z'].map(k=>after.position[k]-before.position[k]))>1);report.pinch={before,after,policy:args.provider==='google-maps'?'SDK-native pinch retained':'Cesium reduced pinch sensitivity'};
 stage='settled-camera';await page.waitForTimeout(1500);const settled=await page.evaluate(()=>window.__mobileDetail.native());await page.waitForTimeout(1500);const final=await page.evaluate(()=>window.__mobileDetail.native());check('stationary-camera-stable',Math.hypot(...['x','y','z'].map(k=>settled.position[k]-final.position[k]))<.01);
 if(args.provider==='cesium-ion')check('full-resting-quality',await page.evaluate(()=>window.__rockdevCesiumDiagnostics().scene.resolutionScale===1));
 check('one-provider-start',await page.evaluate(()=>window.__mobileStarts.length===1));check('no-domain-writes',await page.evaluate(()=>window.__mobileWrites.length===0));
 await page.screenshot({path:join(args.output,'after-gestures.png')});report.passed=true;
}catch(error){report.stage=stage;report.error=stage==='machine-login'?'Machine login failed':String(error.stack).replace(/https?:\/\/[^\s"']+/g,'[URL]').slice(0,2000);process.exitCode=1;if(authenticated){
 report.failureState=await page?.evaluate(()=>({online:navigator.onLine,enabled3d:document.querySelector('[role="switch"][aria-label="Enable 3D view"]')?.getAttribute('aria-checked'),cesium:window.__rockdevCesiumDiagnostics?.(),googleMounted:!!document.querySelector('[data-map-renderer="google-maps"] iframe')})).catch(()=>null);
 await page?.screenshot({path:join(args.output,'failure.png')}).catch(()=>{});
}}
finally{
 report.providerStarts=granted?await page?.evaluate(()=>window.__mobileStarts?.length??null).catch(()=>null):0;
 if(granted)try{await page.evaluate(()=>window.__mobileRestoreFetch?.());await post('development-sessions/revoke',{developmentSessionId:binding.developmentSessionId});report.revoked=true;}catch{report.revoked=false;process.exitCode=1;}
 await cdp?.detach().catch(()=>{});await context?.close().catch(()=>{});await webdriver?.close().catch(()=>{});await device?.close().catch(()=>{});await rm(runtime,{recursive:true,force:true});report.runtimeRemoved=true;
 await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify({passed:report.passed,stage:report.stage,error:report.error}));
}
process.exit(process.exitCode??0);

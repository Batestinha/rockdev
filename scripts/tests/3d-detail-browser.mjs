// Real desktop/Waydroid engines, machine login, then owned offline geometry.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {execFileSync,spawnSync} from 'node:child_process';
import {join,resolve,extname} from 'node:path';
import {chromium,firefox,_android} from 'playwright-core';
import {machineCredential,loginMachine} from './live-map-development-session.mjs';
import {waydroidFirefox} from './waydroid-firefox-page.mjs';
import {cesiumFixture} from './cesium-fixture.mjs';
import {detailLabelTiles} from './detail-label-fixture.mjs';
process.umask(0o077);
const args=Object.fromEntries(Array.from({length:(process.argv.length-2)/2},(_,i)=>[process.argv[2+i*2].slice(2),process.argv[3+i*2]]));
assert(['desktop-chromium','desktop-firefox','waydroid-chromium','waydroid-firefox'].includes(args.browser));
for(const key of ['output','runtime','fixture','credentials'])assert.equal(resolve(args[key]),args[key]);
const root=resolve(import.meta.dirname,'../..'),serial='192.168.240.112:5555';
await mkdir(args.output,{mode:0o700});const runtime=join(args.runtime,'detail-'+args.browser+'-'+Date.now());await mkdir(runtime,{mode:0o700});
const report={browser:args.browser,sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),checks:[],passed:false};
const record=(name,detail)=>{report.checks.push({name,passed:true,detail});console.log(JSON.stringify({check:name,passed:true}));};
let base,context,device,webdriver,page,server,port,authenticated=false,stage='launch';
async function until(fn,ms=45000){const deadline=Date.now()+ms;while(Date.now()<deadline){if(await fn())return;await page.waitForTimeout(150);}throw Error('Timed out: '+stage);}
try{
 if(args.browser==='waydroid-firefox'){webdriver=await waydroidFirefox({binary:join(args.runtime,'geckodriver'),runtime,serial});page=webdriver.page;}
 else if(args.browser==='waydroid-chromium'){const ownership=JSON.parse(await readFile(join(args.runtime,'../waydroid-resources.json'),'utf8'));assert(ownership.packagesInitiallyAbsent.includes('org.chromium.chrome'));assert.equal(spawnSync('adb',['-s',serial,'shell','pm','clear','org.chromium.chrome']).status,0);spawnSync('adb',['-s',serial,'shell','pm','grant','org.chromium.chrome','android.permission.POST_NOTIFICATIONS']);device=(await _android.devices()).find(d=>d.serial()===serial);assert(device);context=await device.launchBrowser({pkg:'org.chromium.chrome',hasTouch:true,args:['--no-first-run','--disable-fre'],timeout:45000});page=await context.newPage();}
 else{context=await (args.browser==='desktop-chromium'?chromium:firefox).launchPersistentContext(join(runtime,'profile'),{headless:false,viewport:{width:1100,height:800},locale:'en-US',...(args.browser==='desktop-chromium'?{executablePath:'/home/sidecar/.local/bin/chromium',args:['--no-sandbox','--disable-dev-shm-usage','--use-gl=angle','--use-angle=gl']}:{firefoxUserPrefs:{'webgl.force-enabled':true}})});page=context.pages()[0]??await context.newPage();}
 stage='machine-login';await loginMachine(page,await machineCredential(args.credentials,'admin'));authenticated=true;report.userAgent=await page.evaluate(()=>navigator.userAgent);record(stage);
 let fixture,coarseFixture,fineFixture,starts=0,missingRequests=0;const labelTiles=await detailLabelTiles(runtime),labelArchives={old:labelTiles.archive(1),current:labelTiles.archive(2)};
 server=createServer(async(req,res)=>{try{
  const path=new URL(req.url,'http://fixture.invalid').pathname;
  const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store'};
  const archive=/^\/fixture\/labels-(old|current)\.pmtiles$/.exec(path);
  if(archive){const bytes=labelArchives[archive[1]],range=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range??'');
   if(range){const start=Number(range[1]),end=Math.min(bytes.length-1,Number(range[2]));res.writeHead(206,{...headers,'content-type':'application/octet-stream','content-range':`bytes ${start}-${end}/${bytes.length}`,'content-length':end-start+1});res.end(bytes.subarray(start,end+1));}
   else{res.writeHead(200,{...headers,'content-type':'application/octet-stream','content-length':bytes.length});res.end(bytes);}return;
  }
  if(path==='/api/v2/rockdev/maps/3d/starts'){
   const chunks=[];for await(const part of req){chunks.push(part);assert(Buffer.concat(chunks).length<4096);}const input=JSON.parse(Buffer.concat(chunks));starts++;
   const root=structuredClone(fixture.tileset);if(starts===1){root.root.geometricError=30;root.root.refine='ADD';root.root.children=[{boundingVolume:root.root.boundingVolume,geometricError:0,content:{uri:base+'/fixture/missing.glb'}}];}
   res.writeHead(200,{...headers,'content-type':'application/json'});res.end(JSON.stringify({schemaVersion:2,provider:'cesium-ion',requestId:input.requestId,
    accountId:'00000000-0000-4000-8000-000000000001',credentialVersion:1,label:'Owned fixture',root:root,
    endpoint:{url:'https://tile.googleapis.com/v1/3dtiles/root.json',attributions:[]}}));return;
  }
  if(path==='/api/v2/rockdev/maps/3d/observations'){res.writeHead(204,headers);res.end();return;}
  if(path==='/fixture/missing.glb'){missingRequests++;res.writeHead(404,headers);res.end();return;}
  const labelTile=/^\/fixture\/labels\/(\d+)\/(\d+)\/(\d+)\.pbf$/.exec(path);
  let data,type;
  if(labelTile){data=labelTiles.tile(...labelTile.slice(1).map(Number));type='application/x-protobuf';}
  else if(path==='/fixture/tileset.json'){data=JSON.stringify(fixture.tileset);type='application/json';}
  else if(path==='/fixture/surface.glb'){data=fixture.glb;type='model/gltf-binary';}
  else if(path==='/fixture/coarse.glb'){data=coarseFixture.glb;type='model/gltf-binary';}
  else if(path==='/fixture/fine.glb'){data=fineFixture.glb;type='model/gltf-binary';}
  else if(path==='/fixture/empty.json'){data=JSON.stringify({asset:{version:'1.1'},geometricError:0,root:{boundingVolume:fixture.tileset.root.boundingVolume,geometricError:0}});type='application/json';}
  else if(path==='/fixture/refinement.json'){data=JSON.stringify({asset:{version:'1.1'},geometricError:1000,root:{...structuredClone(fixture.tileset.root),geometricError:64,refine:'REPLACE',content:{uri:base+'/fixture/coarse.glb'},children:[
   {boundingVolume:fineFixture.tileset.root.boundingVolume,geometricError:0,content:{uri:base+'/fixture/fine.glb'}},
   {boundingVolume:fixture.tileset.root.boundingVolume,geometricError:0,content:{uri:base+'/fixture/empty.json'}}]}});type='application/json';}

  else if(path==='/fixture/facade.png'){data=await readFile(join(root,'scripts/tests/workspace-grid-background.png'));type='image/png';}
  else if(path==='/fixture/label-evidence'){data=JSON.stringify(labelTiles.evidence);type='application/json';}
  else if(path==='/favicon.ico'){res.writeHead(204);res.end();return;}
  else{
   const base=path.startsWith('/cesium/')?join(root,'node_modules/cesium/Build/Cesium'):path.startsWith('/map-assets/')?join(root,'apps/rockdev-web/public'):args.fixture;
   const file=resolve(base,'.'+(path.startsWith('/cesium/')?path.slice(7):path));assert(file.startsWith(base+'/'));
   data=await readFile(file);type=({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.wasm':'application/wasm'})[extname(file)]??'application/octet-stream';
  }
  res.writeHead(200,{...headers,'content-type':type});res.end(data);
 }catch{res.writeHead(404);res.end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;base='http://127.0.0.1:'+port;
 fixture=cesiumFixture(base);coarseFixture=cesiumFixture(base,{color:[.7,.05,.05,1],floorHeight:4});fineFixture=cesiumFixture(base,{halfExtent:100});
 await writeFile(join(args.output,'resources.json'),JSON.stringify({runtime,port,serial:args.browser.startsWith('waydroid')?serial:null}));
 if(args.browser.startsWith('waydroid'))assert.equal(spawnSync('adb',['-s',serial,'reverse','tcp:'+port,'tcp:'+port]).status,0);
 stage='failed-tile-lifetime';page.on?.('pageerror',error=>{(report.browserErrors??=[]).push(error.message);});await page.goto(base+'/test/browser-3d-detail.html');
 const snapshot=()=>page.evaluate(()=>window.detailFixture?.snapshot());
 await until(async()=>{const s=await snapshot();return s?.diagnostics?.phase==='degraded'&&s.diagnostics.scene?.selectedTiles>0;});
 await page.waitForTimeout(1500);const failed=await snapshot();assert(failed.diagnostics.unresolvedTileFailures>0&&missingRequests>0);
 // Raise the real tileset traversal event after the real HTTP failure. This is
 // the regression: completion is not evidence that failed tiles recovered.
 await page.evaluate(()=>{const v=window.detailFixture.viewer();for(let i=0;i<v.scene.primitives.length;i++){const t=v.scene.primitives.get(i);if(t.allTilesLoaded)t.allTilesLoaded.raiseEvent();}});
 await page.waitForTimeout(300);assert.equal((await snapshot()).diagnostics.phase,'degraded');record(stage,await snapshot());
 await page.screenshot({path:join(args.output,'failed-detail.png')});
 stage='explicit-retry';await page.locator('.cesium-map-status button').click();
 await until(async()=>{const s=await snapshot();return s?.diagnostics?.phase==='ready'&&s.diagnostics.scene?.selectedTiles>0&&!s.loading;});
 assert.equal(starts,2);assert.equal((await snapshot()).diagnostics.unresolvedTileFailures,0);record(stage,await snapshot());
 stage='quarter-zoom';const before=await snapshot();await page.locator('.cesium-map-navigation button[aria-label="Zoom in"]').click();
 await page.waitForTimeout(700);const after=await snapshot();assert(Math.abs(after.camera.zoom-before.camera.zoom-.25)<.01);assert(after.collision&&after.inertiaZoom===0);
 assert(after.orientation.every((n,i)=>Math.abs(Math.atan2(Math.sin(n-before.orientation[i]),Math.cos(n-before.orientation[i])))<1e-5));
 await page.locator('.cesium-map-navigation button[aria-label="Zoom out"]').click();await page.waitForTimeout(700);
 assert(Math.abs((await snapshot()).camera.zoom-before.camera.zoom)<.01);record(stage,{before,after});
 stage='native-zoom-input';
 const zoomBefore=await snapshot(),canvasBox=await page.evaluate(()=>{const e=document.querySelector('canvas'),r=e.getBoundingClientRect();e.focus();return {x:r.x+r.width*.5,y:r.y+r.height*.5};});
 if(args.browser.startsWith('desktop')){
  await page.mouse.move(canvasBox.x,canvasBox.y);await page.mouse.wheel(0,-100);await page.waitForTimeout(500);
  assert(Math.abs((await snapshot()).camera.zoom-zoomBefore.camera.zoom-.25)<.02);
  await page.keyboard.press('-');await page.waitForTimeout(500);
  assert(Math.abs((await snapshot()).camera.zoom-zoomBefore.camera.zoom)<.02);
  for(let i=0;i<4;i++){await page.keyboard.press('+');await page.keyboard.press('-');}
  await page.waitForTimeout(600);assert(Math.abs((await snapshot()).camera.zoom-zoomBefore.camera.zoom)<.03);
 }else{
  if(webdriver)await page.touchscreen.pinch(canvasBox.x,canvasBox.y,30,70);
  else{const cdp=await context.newCDPSession(page);try{
   for(let i=0;i<=12;i++){const d=30+40*i/12;await cdp.send('Input.dispatchTouchEvent',{type:i?'touchMove':'touchStart',touchPoints:[{id:1,x:canvasBox.x-d,y:canvasBox.y},{id:2,x:canvasBox.x+d,y:canvasBox.y}]});await page.waitForTimeout(35);}
   await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
  }finally{await cdp.detach();}}
  await page.waitForTimeout(800);const zoomAfter=await snapshot();assert(zoomAfter.camera.zoom>zoomBefore.camera.zoom&&zoomAfter.camera.zoom-zoomBefore.camera.zoom<1.5);
 }
 record(stage,{before:zoomBefore.camera,after:(await snapshot()).camera});
 stage='physical-pan';const box=await page.evaluate(()=>{const r=document.querySelector('canvas').getBoundingClientRect();return {x:r.x+r.width*.3,y:r.y+r.height*.5};});
 const pan=async()=>{if(args.browser.startsWith('waydroid')){
  const p=await page.evaluate(box=>({x:Math.round(box.x*devicePixelRatio),y:Math.round((box.y+screen.height-innerHeight)*devicePixelRatio),dx:Math.round(60*devicePixelRatio)}),box);
  execFileSync('adb',['-s',serial,'shell','input','swipe',String(p.x),String(p.y),String(p.x+p.dx),String(p.y),'600']);
 }else{await page.mouse.move(box.x,box.y);await page.mouse.down();await page.mouse.move(box.x+90,box.y,{steps:25});await page.mouse.up();}};await pan();
 await until(async()=>{const s=await snapshot();return s.trustedInputs>0&&!s.diagnostics.scene.motion.moving&&s.diagnostics.scene.resolutionScale===1;});
 const panned=await snapshot();assert(Math.hypot(...panned.position.map((n,i)=>n-before.position[i]))>1);record(stage,panned);
 stage='first-frame-after-short-rest';
 // Start again immediately after the shared idle deadline. A throttle must not
 // leave this first physical frame at full resolution for another 250 ms.
 await page.evaluate(()=>{window.__firstMotionScale=undefined;const v=window.detailFixture.viewer();const remove=v.scene.postRender.addEventListener(()=>{
  const scene=window.__rockdevCesiumDiagnostics().scene;if(scene.motion.moving){window.__firstMotionScale=scene.resolutionScale;remove();}});});
 await pan();const firstMotionScale=await page.evaluate(()=>window.__firstMotionScale);assert(Number.isFinite(firstMotionScale)&&firstMotionScale<=.85);record(stage,{firstMotionScale});
 await until(async()=>{const s=await snapshot();return !s.diagnostics.scene.motion.moving&&s.diagnostics.scene.resolutionScale===1;});
 stage='slow-device-recovery-hysteresis';
 // Bounded browser-main-thread pressure during real native motion. Full resting
 // quality must return while the lighter *moving* profile survives short rests.
 await page.evaluate(()=>{const v=window.detailFixture.viewer();let frames=18;
  const remove=v.scene.postRender.addEventListener(()=>{if(frames--<=0){remove();return;}const end=performance.now()+40;while(performance.now()<end){}v.scene.requestRender();});});
 await pan();await until(async()=>{const s=await snapshot();return !s.diagnostics.scene.motion.moving&&s.diagnostics.scene.resolutionScale===1;});
 await page.waitForTimeout(3000);const constrained=await snapshot();assert(constrained.diagnostics.scene.motion.constrained);assert.equal(constrained.diagnostics.scene.resolutionScale,1);record(stage,constrained.diagnostics.scene.motion);
 stage='stationary-stability';await page.waitForTimeout(1500);const settled=await snapshot();await page.waitForTimeout(1500);const stable=await snapshot();
 assert(Math.hypot(...stable.position.map((n,i)=>n-settled.position[i]))<.001);assert.equal(stable.diagnostics.scene.resolutionScale,1);record(stage,stable);
 stage='external-empty-subtree-refinement';record(stage,await page.evaluate(()=>window.detailFixture.refinementProof()));
 stage='label-policy-and-encoded-tiles';const proof=await page.evaluate(()=>window.detailFixture.policyProof());record(stage,proof);
 await page.screenshot({path:join(args.output,'recovered.png')});report.passed=true;
}catch(error){report.error=stage==='machine-login'?'Machine login failed':String(error.stack).slice(0,4500);report.stage=stage;
 if(stage==='machine-login')report.loginStructure=await page?.evaluate(()=>({origin:location.origin,path:location.pathname,title:document.title,username:!!document.querySelector('#username'),mfa:!!document.querySelector('#topomare-mfa-code'),canvas:!!document.querySelector('canvas'),signIn:!!document.querySelector('a[href*="/auth/login"]'),errorTitle:document.querySelector('[data-ui=result] h2')?.textContent})).catch(()=>({unavailable:true}));
 if(authenticated)report.failureState=await page?.evaluate(()=>window.detailFixture?.snapshot()).catch(()=>undefined);process.exitCode=1;if(authenticated)await page?.screenshot({path:join(args.output,'failure.png')}).catch(()=>{});}
finally{
 if(context)await context.close().catch(()=>{});if(webdriver)await webdriver.close().catch(()=>{});if(device)await device.close().catch(()=>{});
 if(port&&args.browser.startsWith('waydroid'))spawnSync('adb',['-s',serial,'reverse','--remove','tcp:'+port]);
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await rm(runtime,{recursive:true,force:true});report.runtimeRemoved=true;await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
process.exit(process.exitCode??0);

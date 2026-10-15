// Native camera/input regression. Login through the documented machine path,
// then test production helpers against owned geometry; no paid provider start.
import assert from 'node:assert/strict';
import {readFile,mkdir,writeFile,rm} from 'node:fs/promises';
import {createServer} from 'node:http';
import {execFileSync,spawnSync} from 'node:child_process';
import {join,resolve,extname} from 'node:path';
import {chromium,firefox,_android} from 'playwright-core';
import {machineCredential,loginMachine} from './live-map-development-session.mjs';
import {browserLaunchOptions,inspectBrowserRendering,requireHardwareAcceptance} from './browser-rendering-profile.mjs';
import {unusedLoopbackPort} from './firefox-graphics-probe.mjs';
import {waydroidFirefox} from './waydroid-firefox-page.mjs';
import {cesiumCliffFixture} from './cesium-cliff-fixture.mjs';
import {parkDesktopPointer} from './desktop-pointer.mjs';
import {mobileGestureChecks} from './mobile-gesture-checks.mjs';
process.umask(0o077);
const args=Object.fromEntries(Array.from({length:(process.argv.length-2)/2},(_,i)=>[process.argv[2+i*2].slice(2),process.argv[3+i*2]]));
assert(['desktop-chromium','desktop-firefox','waydroid-chromium','waydroid-firefox'].includes(args.browser));
for(const key of ['output','runtime','fixture','credentials'])assert.equal(resolve(args[key]),args[key]);
const root=resolve(import.meta.dirname,'../..'),serial='192.168.240.112:5555',android=args.browser.startsWith('waydroid');
await mkdir(args.output,{mode:0o700});const runtime=join(args.runtime,'cliff-'+args.browser+'-'+Date.now());await mkdir(runtime,{mode:0o700});
const report={browser:args.browser,sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),checks:[],passed:false};
const record=(name,detail)=>{report.checks.push({name,passed:true,detail});console.log(JSON.stringify({check:name,passed:true}));};
let browser,context,device,webdriver,page,server,port,authenticated=false,stage='launch',touchSession,restorePointer;
async function until(fn,ms=45000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await page.waitForTimeout(150);}throw Error('Timed out: '+stage);}
try{
  if(!android)restorePointer=await parkDesktopPointer(runtime);
  if(args.browser==='waydroid-firefox'){webdriver=await waydroidFirefox({binary:join(args.runtime,'geckodriver'),runtime,serial});page=webdriver.page;}
  else if(args.browser==='waydroid-chromium'){
    const ownership=JSON.parse(await readFile(resolve(args.runtime,'../waydroid-resources.json'),'utf8'));
    assert.equal(ownership.serial,serial);assert(ownership.packagesInitiallyAbsent.includes('org.chromium.chrome'),'Only a task-owned Chromium package may be cleared');
    assert.equal(spawnSync('adb',['-s',serial,'shell','pm','clear','org.chromium.chrome']).status,0);
    device=(await _android.devices()).find(d=>d.serial()===serial);assert(device);
    context=await device.launchBrowser({pkg:'org.chromium.chrome',hasTouch:true,args:['--no-first-run','--disable-fre'],timeout:45000});page=await context.newPage();
  }else{
    const name=args.browser.slice(8),firefoxPort=name==='firefox'?await unusedLoopbackPort():undefined;
    browser=await(name==='chromium'?chromium:firefox).launch(browserLaunchOptions(name,{headed:true,software:false,firefoxPort}));
    report.hardware=await inspectBrowserRendering(browser,name,{headed:true,software:false,firefoxPort});requireHardwareAcceptance(report.hardware);
    context=await browser.newContext({viewport:{width:1200,height:900},locale:'en-US'});page=await context.newPage();
  }
  stage='machine-login';await loginMachine(page,await machineCredential(args.credentials,'admin'));authenticated=true;
  report.userAgent=await page.evaluate(()=>navigator.userAgent);record(stage);
  let fixture;
  const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store'};
  server=createServer(async(req,res)=>{try{
    const path=new URL(req.url,'http://fixture.invalid').pathname;
    let data,type;
    const archive=/^\/fixture\/ferrata\/(display|old)\.pmtiles$/.exec(path);
    if(archive&&args.ferrata){const bytes=await readFile(join(args.ferrata,archive[1]+'.pmtiles')),range=/^bytes=(\d+)-(\d+)$/.exec(req.headers.range??'');
      if(range){const start=Number(range[1]),end=Math.min(bytes.length-1,Number(range[2]));res.writeHead(206,{...headers,'content-type':'application/octet-stream','content-range':`bytes ${start}-${end}/${bytes.length}`,'content-length':end-start+1});res.end(bytes.subarray(start,end+1));}
      else{res.writeHead(200,headers);res.end(bytes);}return;}
    if(path==='/fixture/tileset.json'){data=JSON.stringify(fixture.tileset);type='application/json';}
    else if(path==='/fixture/surface.glb'){data=fixture.glb;type='model/gltf-binary';}
    else if(path==='/favicon.ico'){res.writeHead(204,headers);res.end();return;}
    else{
      const base=path.startsWith('/cesium/')?join(root,'node_modules/cesium/Build/Cesium'):args.fixture;
      const file=resolve(base,'.'+(path.startsWith('/cesium/')?path.slice(7):path));assert(file.startsWith(base+'/'));
      data=await readFile(file);type=({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.wasm':'application/wasm'})[extname(file)]??'application/octet-stream';
    }
    res.writeHead(200,{...headers,'content-type':type});res.end(data);
  }catch{res.writeHead(404,headers);res.end();}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;
  const base='http://127.0.0.1:'+port;fixture=cesiumCliffFixture(base);
  await writeFile(join(args.output,'resources.json'),JSON.stringify({runtime,port,serial:android?serial:null}));
  if(android)assert.equal(spawnSync('adb',['-s',serial,'reverse','tcp:'+port,'tcp:'+port]).status,0);
  stage='owned-cliff-ready';await page.goto(base+'/test/browser-cliff-navigation.html'+(args.legacy==='1'?'?legacy=1':''));
  const snapshot=()=>page.evaluate(()=>window.cliffFixture?.snapshot());
  await until(async()=>{const s=await snapshot();return s?.ready&&!s.moving;});await page.waitForTimeout(500);
  await page.screenshot({path:join(args.output,'cliff-start.png')});record(stage);
  if(args.gestures==='1'){
    assert(android);await page.evaluate(()=>window.cliffFixture.gestureReset());await page.waitForTimeout(1500);
    if(!webdriver)touchSession=await context.newCDPSession(page);
    report.mobileGestures=await mobileGestureChecks({page,cdp:touchSession,webdriver,output:args.output});
    report.passed=report.mobileGestures.passed;if(!report.passed)process.exitCode=1;
  }else{
  const box=await page.evaluate(()=>{const r=document.querySelector('canvas').getBoundingClientRect();return {x:r.x,y:r.y,width:r.width,height:r.height};});
  stage=android?'native-two-finger-rotation-and-tilt-limits':'native-control-left-cliff-rotation-and-tilt-limits';
  await page.evaluate(()=>window.cliffFixture.start());
  const tiltLegs=[];
  const leg=async(action)=>{const before=(await snapshot()).pitch;await action();await page.waitForTimeout(80);tiltLegs.push((await snapshot()).pitch-before);};
  if(!android){
    const start=[box.x+box.width*.5,box.y+box.height*.55];
    await page.keyboard.down('Control');await page.mouse.move(...start);await page.mouse.down({button:'left'});
    for(const [x,y] of [[.7,.4],[.3,.75],[.7,.25],[.5,.55]])
      await page.mouse.move(box.x+box.width*x,box.y+box.height*y,{steps:180});
    for(const y of [.1,.9,.1,.9])await leg(()=>page.mouse.move(box.x+box.width*.5,box.y+box.height*y,{steps:180}));
    await page.mouse.up({button:'left'});await page.keyboard.up('Control');
  }else{
    const x=box.x+box.width*.5,y=box.y+box.height*.55,radius=Math.min(50,box.width*.12);
    if(webdriver){
      await page.touchscreen.rotate(x,y,radius);
      for(const sign of [-1,1,-1,1])await leg(async()=>{for(let sweep=0;sweep<4;sweep++)await page.touchscreen.tilt(x,box.y+box.height*(sign<0?.85:.15),sign*box.height*.7,radius);});
    }else{
      touchSession=await context.newCDPSession(page);
      const gesture=async(kind,sign)=>{
        const startY=kind==='tilt'?box.y+box.height*(sign<0?.85:.15):y;
        const points=t=>[-1,1].map((side,id)=>({id,x:x+side*radius*Math.cos(kind==='rotate'?.7*t:0),y:startY+(kind==='tilt'?sign*box.height*.7*t:side*radius*Math.sin(.7*t)),radiusX:2,radiusY:2,force:1}));
        await touchSession.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(0)});
        for(let step=1;step<=90;step++){await touchSession.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(step/90)});await page.waitForTimeout(17);}
        await touchSession.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
      };
      await gesture('rotate',1);for(const sign of [-1,1,-1,1])await leg(async()=>{for(let sweep=0;sweep<4;sweep++)await gesture('tilt',sign);});
    }
  }
  await page.waitForTimeout(800);const result=await page.evaluate(()=>window.cliffFixture.stop());
  await writeFile(join(args.output,'owned-camera-trace.json'),JSON.stringify(result));
  const frames=result.frames,angles=frames.slice(1).map((f,i)=>Math.acos(Math.max(-1,Math.min(1,f.direction.reduce((sum,v,j)=>sum+v*frames[i].direction[j],0))))*180/Math.PI);
  const steps=frames.slice(1).map((f,i)=>Math.hypot(...f.position.map((v,j)=>v-frames[i].position[j])));
  const metrics={frames:frames.length,trustedInputs:result.trustedInputs,collision:result.collision,stops:result.stops,
    maxDirectionStepDegrees:Math.max(...angles),maxPositionStepMetres:Math.max(...steps),
    tiltLegs,pitchRange:Math.max(...frames.map(f=>f.pitch))-Math.min(...frames.map(f=>f.pitch)),minimumClearance:Math.min(...frames.filter(f=>f.clearance!==null).map(f=>f.clearance))};
  report.cameraMetrics=metrics;
  assert(metrics.frames>30&&metrics.trustedInputs>20,'The test must exercise real input and camera frames');
  if(args.legacy==='1'){
    assert(metrics.maxDirectionStepDegrees>12||metrics.maxPositionStepMetres>8,'The owned cliff must reproduce the unprotected jump');record('baseline-defect-reproduced',metrics);
  }else{
    assert(metrics.collision,'Native terrain collision must remain enabled');
    assert(metrics.maxDirectionStepDegrees<12&&metrics.maxPositionStepMetres<8,'Camera teleported: '+JSON.stringify(metrics));
    assert(metrics.pitchRange>1,'Both tilt limits must remain reachable');
    const swings=tiltLegs.filter(delta=>Math.abs(delta)>.2);
    assert(swings.length>=3&&swings.slice(1).every((delta,i)=>delta*swings[i]<0),'Reversing at the tilt limits must continue moving the camera: '+JSON.stringify(tiltLegs));
    assert(metrics.minimumClearance>=-.1,'Camera penetrated the owned cliff: '+JSON.stringify(metrics));record(stage,metrics);
    await page.screenshot({path:join(args.output,'cliff-after-limits.png')});
    stage='tilt-starting-on-sky-keeps-reverse-direction';
    const beforeSky=await page.evaluate(()=>window.cliffFixture.sky());await page.waitForTimeout(200);
    const x=box.x+box.width*.5,y=box.y+box.height*.12,dy=box.height*.72,radius=Math.min(50,box.width*.12);
    if(!android){
      await page.keyboard.down('Control');await page.mouse.move(x,y);await page.mouse.down({button:'left'});
      await page.mouse.move(x,y+dy,{steps:180});await page.mouse.up({button:'left'});await page.keyboard.up('Control');
    }else if(webdriver)await page.touchscreen.tilt(x,y,dy,radius);
    else{
      const points=t=>[-1,1].map((side,id)=>({id,x:x+side*radius,y:y+dy*t,radiusX:2,radiusY:2,force:1}));
      await touchSession.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:points(0)});
      for(let step=1;step<=90;step++){await touchSession.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:points(step/90)});await page.waitForTimeout(17);}
      await touchSession.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
    }
    await page.waitForTimeout(250);const afterSky=(await snapshot()).pitch;
    assert(afterSky<beforeSky-.1,'Dragging back from sky must tilt down, not push against the horizon: '+JSON.stringify({beforeSky,afterSky}));
    record(stage,{beforeSky,afterSky});
    for(const kind of ['REGION','AREA','SECTOR']){
      stage='elevated-'+kind.toLowerCase()+'-bounds';const expected=await page.evaluate(kind=>window.cliffFixture.fit(kind),kind);
      await page.waitForTimeout(600);const view=await page.evaluate(()=>window.cliffFixture.camera());
      assert(view.zoom<=expected.maximum+.05,'Container exceeded its configured zoom: '+JSON.stringify(view));record(stage,{view,maximum:expected.maximum});
    }
  }
  if(args.ferrata){stage='ferrata-extraction-encoding-and-rendering';record(stage,await page.evaluate(()=>window.cliffFixture.ferrata()));}
  if(android&&args.legacy!=='1'){
    stage='practical-mobile-gestures';await page.evaluate(()=>window.cliffFixture.gestureReset());await page.waitForTimeout(1500);
    report.mobileGestures=await mobileGestureChecks({page,cdp:touchSession,webdriver,output:args.output});
    assert(report.mobileGestures.passed,'Practical mobile gesture regression failed');record(stage);
  }
  await page.evaluate(()=>window.cliffFixture.destroy());report.passed=true;
  }
}catch(error){report.stage=stage;report.error=stage==='machine-login'?'Machine login failed':String(error.stack).slice(0,3500);process.exitCode=1;if(authenticated)await page?.screenshot({path:join(args.output,'failure.png')}).catch(()=>{});}
finally{
  await touchSession?.detach().catch(()=>{});await context?.close().catch(()=>{});await browser?.close().catch(()=>{});await webdriver?.close().catch(()=>{});await device?.close().catch(()=>{});
  if(port&&android)spawnSync('adb',['-s',serial,'reverse','--remove','tcp:'+port]);
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  if(restorePointer)try{report.desktopPointer=await restorePointer();}catch(error){report.pointerRestoreError=String(error.message);report.passed=false;process.exitCode=1;}
  await rm(runtime,{recursive:true,force:true});report.runtimeRemoved=true;await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
process.exit(process.exitCode??0);

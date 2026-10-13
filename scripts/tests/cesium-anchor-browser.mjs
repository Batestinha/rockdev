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
process.umask(0o077);
const args=Object.fromEntries(Array.from({length:(process.argv.length-2)/2},(_,i)=>[process.argv[2+i*2].slice(2),process.argv[3+i*2]]));
assert(['desktop-chromium','desktop-firefox','waydroid-chromium','waydroid-firefox'].includes(args.browser));
for(const key of ['output','runtime','fixture','credentials'])assert.equal(resolve(args[key]),args[key]);
const root=resolve(import.meta.dirname,'../..'),serial='192.168.240.112:5555';
await mkdir(args.output,{mode:0o700});const runtime=join(args.runtime,'anchor-'+args.browser+'-'+Date.now());await mkdir(runtime,{mode:0o700});
const report={browser:args.browser,sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),checks:[],passed:false};
const record=(name,detail)=>{report.checks.push({name,passed:true,detail});console.log(JSON.stringify({check:name,passed:true}));};
let context,device,webdriver,page,server,port,authenticated=false,stage='launch',releaseFine;
async function until(fn,ms=45000){const deadline=Date.now()+ms;while(Date.now()<deadline){if(await fn())return;await page.waitForTimeout(150);}throw Error('Timed out: '+stage);}
try{
 if(args.browser==='waydroid-firefox'){webdriver=await waydroidFirefox({binary:join(args.runtime,'geckodriver'),runtime,serial});page=webdriver.page;}
 else if(args.browser==='waydroid-chromium'){device=(await _android.devices()).find(d=>d.serial()===serial);assert(device);context=await device.launchBrowser({pkg:'org.chromium.chrome',args:['--no-first-run','--disable-fre'],timeout:45000});page=await context.newPage();}
 else{context=await (args.browser==='desktop-chromium'?chromium:firefox).launchPersistentContext(join(runtime,'profile'),{headless:false,viewport:{width:1100,height:800},locale:'en-US',...(args.browser==='desktop-chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']}:{firefoxUserPrefs:{'webgl.force-enabled':true}})});page=context.pages()[0]??await context.newPage();}
 stage='machine-login';await loginMachine(page,await machineCredential(args.credentials,'admin'));authenticated=true;report.userAgent=await page.evaluate(()=>navigator.userAgent);record(stage);
 let fixture;const gate=new Promise(resolve=>{releaseFine=resolve;});
 server=createServer(async(req,res)=>{try{
  const path=new URL(req.url,'http://fixture.invalid').pathname;
  const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store'};
  if(path==='/fixture/refine'){assert.equal(req.method,'POST');releaseFine();res.writeHead(204,headers);res.end();return;}
  let data,type;
  if(path==='/fixture/tileset.json'){data=JSON.stringify(fixture.tileset);type='application/json';}
  else if(path==='/fixture/surface.glb'||path==='/fixture/fine.glb'){if(path.includes('fine'))await gate;data=fixture.glb;type='model/gltf-binary';}
  else if(path==='/fixture/facade.png'){data=await readFile(join(root,'scripts/tests/workspace-grid-background.png'));type='image/png';}
  else if(path==='/favicon.ico'){res.writeHead(204);res.end();return;}
  else{
   const base=path.startsWith('/cesium/')?join(root,'node_modules/cesium/Build/Cesium'):args.fixture;
   const file=resolve(base,'.'+(path.startsWith('/cesium/')?path.slice(7):path));assert(file.startsWith(base+'/'));
   data=await readFile(file);type=({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.wasm':'application/wasm'})[extname(file)]??'application/octet-stream';
  }
  res.writeHead(200,{...headers,'content-type':type});res.end(data);
 }catch{res.writeHead(404);res.end();}});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;const base='http://127.0.0.1:'+port;
 fixture=cesiumFixture(base);const tile=fixture.tileset.root;tile.geometricError=24;tile.refine='REPLACE';
 tile.children=[{boundingVolume:tile.boundingVolume,geometricError:0,transform:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,40,1],content:{uri:base+'/fixture/fine.glb'}}];
 await writeFile(join(args.output,'resources.json'),JSON.stringify({runtime,port,serial:args.browser.startsWith('waydroid')?serial:null}));
 if(args.browser.startsWith('waydroid'))assert.equal(spawnSync('adb',['-s',serial,'reverse','tcp:'+port,'tcp:'+port]).status,0);
 stage='coarse-mesh';await page.goto(base+'/test/browser-cesium-anchor.html');
 const snapshot=()=>page.evaluate(()=>window.anchorFixture?.snapshot());
 await until(async()=>{const s=await snapshot();return s&&s.height>95&&s.height<105&&s.scale===1&&!s.motion.moving;});
 const coarse=await snapshot();record(stage,coarse);await page.screenshot({path:join(args.output,'coarse.png')});
 stage='delayed-refinement';await page.locator('#refine').click();
 // Observe long enough to expose repeated rest/motion LOD cycles.
 const samples=[];for(let i=0;i<24;i++){await page.waitForTimeout(500);samples.push(await snapshot());}
 await writeFile(join(args.output,'refinement.json'),JSON.stringify(samples,null,2)+'\n');
 const last=samples.at(-1),settled=samples.slice(-8);
 assert(last.height>135&&last.height<145,'The detailed surface must be rendered');
 assert.equal(last.refinementMotionFrames,0,'Terrain corrections must never activate navigation quality');
 assert(settled.every(s=>s.scale===1&&!s.motion.moving),'Automatic height corrections must settle at full quality');
 assert.equal(new Set(settled.map(s=>s.corrections)).size,1,'No repeated corrections on an unchanged detailed mesh');
 assert(last.corrections>coarse.corrections,'A late refinement must still correct the geographic anchor');
 assert(last.collision);record(stage,{coarse,last});await page.screenshot({path:join(args.output,'refined.png')});
 stage='native-pan';const box=await page.evaluate(()=>{const r=document.querySelector('canvas').getBoundingClientRect();return {x:r.x+r.width*.3,y:r.y+r.height*.5};});
 if(args.browser.startsWith('waydroid')){
  if(page.bringToFront)await page.bringToFront();
  if(device)await device.tap({text:'No thanks'},{timeout:1500}).catch(()=>{});
  await page.waitForTimeout(300);
  const p=await page.evaluate(box=>({x:Math.round(box.x*devicePixelRatio),y:Math.round((box.y+screen.height-innerHeight)*devicePixelRatio),dx:Math.round(60*devicePixelRatio)}),box);
  await writeFile(join(args.output,'native-pan-input.json'),JSON.stringify({point:p,viewport:await page.evaluate(()=>({width:innerWidth,height:innerHeight,screenWidth:screen.width,screenHeight:screen.height,dpr:devicePixelRatio}))}));
  await writeFile(join(args.output,'native-screen-before-pan.png'),execFileSync('adb',['-s',serial,'exec-out','screencap','-p'],{maxBuffer:16*1024**2}));
  execFileSync('adb',['-s',serial,'shell','input','swipe',String(p.x),String(p.y),String(p.x+p.dx),String(p.y),'600']);
 }else{await page.mouse.move(box.x,box.y);await page.mouse.down();await page.mouse.move(box.x+90,box.y,{steps:20});await page.mouse.up();}
 await until(async()=>{const s=await snapshot();return s.trustedInputs>0&&!s.motion.moving&&s.scale===1;});
 const panned=await snapshot();assert(Math.hypot(...panned.position.map((v,i)=>v-last.position[i]))>1);assert(panned.collision);record(stage,panned);
 stage='anchor-cancelled';await page.waitForTimeout(1500);const after=await snapshot();assert.equal(after.queries,panned.queries);assert.equal(after.corrections,panned.corrections);record(stage,after);
 stage='explicit-recenter';await page.locator('#recenter').click();await until(async()=>{const s=await snapshot();return s.queries>after.queries&&!s.motion.moving&&s.scale===1;});
 await page.waitForTimeout(2000);const recentered=await snapshot();assert(recentered.queries>after.queries);assert(recentered.collision);record(stage,recentered);
 await page.evaluate(()=>window.anchorFixture.destroy());report.passed=true;
}catch(error){report.error=stage==='machine-login'?'Machine login failed':String(error.stack).slice(0,4500);report.stage=stage;process.exitCode=1;if(authenticated)await page?.screenshot({path:join(args.output,'failure.png')}).catch(()=>{});}
finally{
 releaseFine?.();if(context)await context.close().catch(()=>{});if(webdriver)await webdriver.close().catch(()=>{});if(device)await device.close().catch(()=>{});
 if(port&&args.browser.startsWith('waydroid'))spawnSync('adb',['-s',serial,'reverse','--remove','tcp:'+port]);
 if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 await rm(runtime,{recursive:true,force:true});report.runtimeRemoved=true;await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
process.exit(process.exitCode??0);

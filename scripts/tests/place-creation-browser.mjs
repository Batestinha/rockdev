// Real desktop/Waydroid place creation with owned HTTP responses and real map engines.
// Machine login precedes local fixture navigation; no production field writes.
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
import {placeCreationFixture} from './place-creation-fixture.mjs';
process.umask(0o077);
const args=Object.fromEntries(Array.from({length:(process.argv.length-2)/2},(_,i)=>[process.argv[2+i*2].slice(2),process.argv[3+i*2]]));
assert(['desktop-chromium','desktop-firefox','waydroid-chromium','waydroid-firefox'].includes(args.browser));
for(const key of ['output','runtime','fixture','credentials'])assert.equal(resolve(args[key]),args[key]);
const root=resolve(import.meta.dirname,'../..'),serial='192.168.240.112:5555',android=args.browser.startsWith('waydroid');
await mkdir(args.output,{mode:0o700});const runtime=join(args.runtime,'creation-'+args.browser+'-'+Date.now());await mkdir(runtime,{mode:0o700});
const report={browser:args.browser,sourceCommit:execFileSync('git',['rev-parse','HEAD'],{cwd:root,encoding:'utf8'}).trim(),checks:[],passed:false};
const record=(name,detail)=>{report.checks.push({name,passed:true,detail});console.log(JSON.stringify({check:name,passed:true}));};
let browser,context,device,webdriver,page,server,port,fixture,authenticated=false,stage='launch',touchSession;
async function until(fn,ms=45000){const end=Date.now()+ms;while(Date.now()<end){if(await fn())return;await page.waitForTimeout(150);}throw Error('Timed out: '+stage);}
try{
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
  const raster=await readFile(join(root,'scripts/tests/workspace-grid-background.png'));
  const headers={'Cross-Origin-Opener-Policy':'same-origin','Cross-Origin-Embedder-Policy':'require-corp','Cross-Origin-Resource-Policy':'same-origin','Cache-Control':'no-store'};
  server=createServer(async(req,res)=>{try{
    if(await fixture.handle(req,res))return;
    const path=new URL(req.url,'http://fixture.invalid').pathname;
    if(path==='/favicon.ico'){res.writeHead(204,headers);res.end();return;}
    const base=path.startsWith('/cesium/')?join(root,'node_modules/cesium/Build/Cesium'):args.fixture;
    const file=resolve(base,'.'+(path.startsWith('/cesium/')?path.slice(7):path));assert(file.startsWith(base+'/'));
    const data=await readFile(file),type=({'.html':'text/html','.js':'text/javascript','.css':'text/css','.json':'application/json','.png':'image/png','.jpg':'image/jpeg','.wasm':'application/wasm'})[extname(file)]??'application/octet-stream';
    res.writeHead(200,{...headers,'content-type':type});res.end(data);
  }catch(error){fixture?.errors.push(String(error));res.writeHead(404,headers);res.end();}});
  await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;
  const base='http://127.0.0.1:'+port;fixture=placeCreationFixture(base,raster);
  await writeFile(join(args.output,'resources.json'),JSON.stringify({runtime,port,serial:android?serial:null}));
  if(android)assert.equal(spawnSync('adb',['-s',serial,'reverse','tcp:'+port,'tcp:'+port]).status,0);
  const clickNative=async(selector)=>{
    if(!webdriver){await page.locator(selector).click();return;}
    await page.evaluate(s=>document.querySelector(s)?.scrollIntoView({block:'center',inline:'nearest',behavior:'instant'}),selector);
    await page.waitForTimeout(350);
    let point;
    await until(async()=>{point=await page.evaluate(s=>{
      const e=document.querySelector(s),r=e?.getBoundingClientRect();if(!r)return null;
      const x=r.x+r.width/2,y=r.y+r.height/2,hit=document.elementFromPoint(x,y);
      return x>0&&y>0&&x<innerWidth&&y<innerHeight&&(hit===e||e.contains(hit))?{x,y}:null;
    },selector);return !!point;});
    await page.locator(selector).click();
  };
  const clickText=async(text,selector='button')=>{
    await until(()=>page.evaluate(({text,selector})=>{
      document.querySelectorAll('[data-native-test-action]').forEach(e=>e.removeAttribute('data-native-test-action'));
      const e=[...document.querySelectorAll(selector)].find(e=>e.getClientRects().length&&e.textContent.trim()===text);
      if(!e)return false;e.setAttribute('data-native-test-action','1');e.scrollIntoView({block:'center'});return true;
    },{text,selector}));await clickNative('[data-native-test-action="1"]');
  };
  const bodyText=()=>page.evaluate(()=>document.body.innerText);
  // There is no Hide panel: a mode closes from its chrome, a tool or selection panel from its X.
  const closeOpenPanel=async()=>{
    const found=await page.evaluate(()=>{document.querySelectorAll('[data-native-test-action]').forEach(e=>e.removeAttribute('data-native-test-action'));
      const e=[...document.querySelectorAll('#workspace-context .workspace-mode-close,.workspace-detail-panel:not([hidden]) .workspace-panel-heading-actions [aria-label="Close selection"]')].find(e=>e.getClientRects().length);
      if(!e)return false;e.setAttribute('data-native-test-action','1');return true;});
    if(found){await clickNative('[data-native-test-action="1"]');await until(()=>page.evaluate(()=>document.querySelector('#workspace-context').hidden));}
  };
  stage='workspace-ready';await page.goto(base+'/test/browser-workspace-discovery.html?creation=1&map=-9.15,38.75,17,0');
  await until(()=>page.evaluate(()=>!!window.workspaceDiscoveryFixture?.map?.isStyleLoaded()));record(stage);
  assert(!(await bodyText()).includes('This page cannot read the current Rockdev data'),'The owned catalog must satisfy the current contract');
  const propose=async(name)=>{
    // The compact layout keeps the current sheet open after closing its detail.
    // Return to the map before using its proposal button, as a person would.
    const addButton=()=>page.evaluate(()=>{const button=[...document.querySelectorAll('button')].find(e=>e.getClientRects().length&&['Add','Add boulder'].includes(e.textContent.trim()));
      return button?{label:button.textContent.trim(),menu:button.getAttribute('aria-haspopup')==='menu'}:undefined;});
    if(android&&!await addButton())await closeOpenPanel();
    const add=await addButton();assert(add,'Add is visible');
    await clickText(add.label);if(add.menu)await clickText('Add boulder','[role="menuitem"]');
    await page.locator('.create-location-card [data-ui=segmented]').getByText('Coordinates',{exact:true}).click();
    await page.locator('.create-location-card #name').fill(name);
    await page.locator('.create-location-card #latitude').fill('38.7499');
    await page.locator('.create-location-card #longitude').fill('-9.15');
    await page.waitForTimeout(600);
  };
  const cursor=async()=>{await page.waitForTimeout(200);return page.evaluate(()=>{
    const c=document.querySelector('.cesium-map-host canvas')??document.querySelector('canvas.maplibregl-canvas');return getComputedStyle(c).cursor;
  });};
  stage='creation-retry-retains-draft';await propose('Owned boulder one');await clickText('Create boulder');
  await until(async()=>(await bodyText()).includes('Owned fixture recoverable save failure'));
  assert.equal(await page.evaluate(()=>document.querySelector('.create-location-card #name').value),'Owned boulder one');
  await clickText('Create boulder');await until(async()=>(await bodyText()).includes('Boulder saved'));
  assert.equal(fixture.created.size,1);assert.equal(fixture.mutations.length,2);assert.equal(fixture.mutations[0].mutationId,fixture.mutations[1].mutationId);record(stage);
  stage='saved-place-ends-coordinate-picking';assert.notEqual(await cursor(),'crosshair');record(stage);
  await clickText('', '.workspace-detail-panel[aria-label="Owned boulder one"] .workspace-panel-heading-actions [aria-label="Close selection"]');
  stage='completed-creation-has-no-resume-banner';await page.waitForTimeout(300);
  assert(!(await bodyText()).includes('A saved boulder photo workspace is available'));assert(!(await bodyText()).includes('Resume photos and topos'));
  assert.notEqual(await cursor(),'crosshair');record(stage);await page.screenshot({path:join(args.output,'creation-completed.png')});
  stage='unfinished-draft-retained';await propose('Retained unfinished boulder');
  await clickText('', '.workspace-detail-panel[aria-label="Add boulder"] .workspace-panel-heading-actions [aria-label="Close selection"]');
  assert.notEqual(await cursor(),'crosshair');
  await page.locator(android?'.workspace-mobile-menu-toggle':'.workspace-menu-toggle').click();
  await page.locator('.workspace-task-rail').getByRole('button',{name:/^My work/}).click();
  await until(async()=>(await bodyText()).includes('Unfinished new place'));
  await page.getByRole('region',{name:'My work',exact:true}).getByRole('button',{name:'Resume',exact:true}).first().click();
  assert.equal(await page.evaluate(()=>document.querySelector('.create-location-card #name').value),'Retained unfinished boulder');record(stage);
  stage='discard-ends-coordinate-picking';await clickText('Discard draft');assert.notEqual(await cursor(),'crosshair');
  assert(!(await bodyText()).includes('Unfinished new place'));assert.equal(fixture.created.size,1);record(stage);
  stage='cesium-creation';
  if(android)await closeOpenPanel();
  const summary='.rockdev-map-legend > summary';
  const opened=await page.evaluate(()=>document.querySelector('.rockdev-map-legend').open);if(!opened)await clickNative(summary);
  await clickNative('[role="switch"][aria-label="Enable 3D view"]');
  await until(()=>page.evaluate(()=>window.__rockdevCesiumDiagnostics?.().phase==='ready'));
  await clickNative(summary);await propose('Owned boulder two');await clickText('Create boulder');
  await until(()=>Promise.resolve(fixture.created.size===2));await until(async()=>(await bodyText()).includes('Boulder saved'));
  assert.notEqual(await cursor(),'crosshair');await clickText('Open place');await page.waitForTimeout(500);
  assert(!(await bodyText()).includes('Resume photos and topos'));assert.notEqual(await cursor(),'crosshair');record(stage);
  report.requests={created:fixture.created.size,attempts:fixture.mutations.length,errors:fixture.errors};assert.deepEqual(fixture.errors,[]);
  await page.screenshot({path:join(args.output,'cesium-created.png')});report.passed=true;
}catch(error){report.stage=stage;report.error=stage==='machine-login'?'Machine login failed':String(error.stack).slice(0,3500);process.exitCode=1;if(authenticated&&fixture){report.failureState=await page.evaluate(()=>({body:document.body.innerText.slice(-12000),fields:[...document.querySelectorAll('.create-location-card input')].map(e=>({id:e.id,value:e.value})),validation:[...document.querySelectorAll('[data-ui=form-item-message][data-status=error]')].map(e=>e.textContent)})).catch(()=>null);report.attempts=fixture.mutations.length;}if(authenticated)await page?.screenshot({path:join(args.output,'failure.png')}).catch(()=>{});}
finally{
  if(fixture)report.fixtureErrors=fixture.errors;
  await touchSession?.detach().catch(()=>{});await context?.close().catch(()=>{});await browser?.close().catch(()=>{});await webdriver?.close().catch(()=>{});await device?.close().catch(()=>{});
  if(port&&android)spawnSync('adb',['-s',serial,'reverse','--remove','tcp:'+port]);
  if(server){server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
  await rm(runtime,{recursive:true,force:true});report.runtimeRemoved=true;await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n');console.log(JSON.stringify(report));
}
process.exit(process.exitCode??0);

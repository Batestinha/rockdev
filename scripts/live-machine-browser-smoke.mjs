// Real, read-only browser acceptance. Credentials never leave the private mount.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';

process.umask(0o077);
const args={};
assert.equal((process.argv.length-2)%2,0);
for(let i=2;i<process.argv.length;i+=2){
  const key=process.argv[i].replace(/^--/u,'');
  assert(['credentials','output','browser','role','mobile'].includes(key)&&!args[key]);args[key]=process.argv[i+1];
}
assert(['chromium','firefox'].includes(args.browser));
assert(['viewer','contributor_a','contributor_b','admin'].includes(args.role));
assert(args.mobile===undefined||['true','false'].includes(args.mobile));
for(const key of ['credentials','output'])assert(args[key]&&args[key]===resolve(args[key]));
const origin='https://rockdev.topomare.de',mobile=args.mobile==='true';
const file=await open(join(args.credentials,`${args.role}.json`),constants.O_RDONLY|constants.O_NOFOLLOW);
let credential;
try{
  const s=await file.stat();assert(s.isFile()&&s.uid===process.geteuid()&&s.nlink===1&&(s.mode&0o077)===0&&s.size<=4096);
  credential=JSON.parse(await file.readFile('utf8'));
}finally{await file.close();}
assert.equal(credential.issuer,'https://auth.topomare.de/realms/topomare');
assert(/^rockdev-e2e-[a-f0-9]{8}-(viewer|contributor-a|contributor-b|admin)$/u.test(credential.username));
function totp(seed){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,value=0;
  for(const char of seed){const n=alphabet.indexOf(char);assert(n>=0);value=(value<<5)|n;bits+=5;
    if(bits>=8){bytes.push((value>>>(bits-=8))&255);value&=(1<<bits)-1;}}
  const counter=Buffer.alloc(8);counter.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',Buffer.from(bytes)).update(counter).digest(),offset=digest.at(-1)&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');
}
await mkdir(args.output,{mode:0o700});
const engine={chromium,firefox}[args.browser];
let browser,context,page,stage='launch',authenticated=false,failed=false;
const checks=[],errors=[],blockedWrites=[],mapRuntimeRequests=[],tileResults=[],assetFailures=[];
const record=(name,detail)=>{checks.push({name,passed:true,detail});console.log(JSON.stringify({check:name,passed:true,role:args.role}));};
try{
  browser=await engine.launch({headless:process.env.ROCKDEV_BROWSER_HEADED!=='1',
    ...(args.browser==='chromium'?{...(process.env.ROCKDEV_TEST_CHROMIUM?{executablePath:process.env.ROCKDEV_TEST_CHROMIUM}:{}),
      args:['--no-sandbox','--disable-dev-shm-usage','--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']}:
      {firefoxUserPrefs:{'webgl.force-enabled':true,'gfx.webrender.software':true}})});
  context=await browser.newContext({viewport:mobile?{width:390,height:844}:{width:1440,height:1000},
    locale:'en-US',...(mobile?{hasTouch:true,...(args.browser==='chromium'?{isMobile:true}:{})}:{})});
  await context.addInitScript(()=>{
    if(location.hostname!=='rockdev.topomare.de')return;
    localStorage.setItem('topomare-ui-preferences-v1',JSON.stringify({version:1,language:'en',theme:'dark'}));
    localStorage.setItem('rockdev-language-v1','en');
  });
  page=await context.newPage();
  page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(45000);
  page.on('response',response=>{const u=new URL(response.url());if(u.hostname==='tile.googleapis.com')tileResults.push({status:response.status(),kind:u.pathname.endsWith('.json')?'metadata':'tile'});});
  page.on('requestfailed',request=>{const u=new URL(request.url());if(u.pathname.startsWith('/cesium/')||u.hostname==='tile.googleapis.com')assetFailures.push({origin:u.origin,kind:u.pathname.startsWith('/cesium/')?'engine':'tile'});});
  page.on('pageerror',error=>{if(authenticated)errors.push({name:error.name});});
  stage='machine-login';await page.goto(origin,{waitUntil:'domcontentloaded',timeout:45000});
  for(let i=0;i<12;i++){
    if(new URL(page.url()).origin===origin&&await page.locator('canvas.maplibregl-canvas').isVisible().catch(()=>false))break;
    if(await page.locator('#username').isVisible()){
      await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);await page.locator('#kc-login').click();
    }else if(await page.locator('#topomare-mfa-select-form').isVisible()){
      await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
    }else if(await page.locator('#topomare-mfa-code').isVisible()){
      // Independent browser contexts must not replay the preceding TOTP period.
      await page.waitForTimeout(30050-Date.now()%30000);
      await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
    }else{
      const link=page.locator('a[href*="/auth/login"]').first();if(await link.isVisible())await link.click();
    }
    await page.waitForTimeout(1000);
  }
  await page.waitForURL(url=>url.origin===origin,{timeout:45000});
  await page.locator('canvas.maplibregl-canvas').waitFor({state:'visible',timeout:45000});
  authenticated=true;credential=undefined;record('fresh-machine-login',{role:args.role});
  // No fixture writes, proposals, scanning changes, or saved human sessions.
  // Starting a real 3D renderer must retain the application's usage accounting.
  await context.route('**/api/**',route=>{
    const request=route.request(),url=new URL(request.url());
    if(url.origin===origin&&!['GET','HEAD','OPTIONS'].includes(request.method())){
      if(request.method()==='POST'&&['/api/v1/rockdev/maps/cesium-3d/starts',
        '/api/v1/rockdev/maps/cesium-3d/observations'].includes(url.pathname)){
        mapRuntimeRequests.push({method:request.method(),path:url.pathname});return route.continue();
      }
      blockedWrites.push({method:request.method(),path:url.pathname});return route.abort('blockedbyclient');
    }
    return route.continue();
  });
  stage='saved-map-camera';await page.goto(origin+'/?view=map&map=-9.1427,38.7369,17,0',{waitUntil:'domcontentloaded'});
  await page.locator('.site-map .maplibregl-canvas').waitFor({state:'visible',timeout:45000});
  await page.locator('.rockdev-map-legend > summary').waitFor({state:'visible',timeout:45000});
  await page.waitForTimeout(1800);
  const camera=()=>new URL(page.url()).searchParams.get('map')?.split(',').map(Number);
  const before=camera();assert(before&&Math.abs(before[2]-17)<0.02);record('saved-map-camera',{zoom:before[2]});
  stage='public-progress-and-role-boundary';
  const status=await page.evaluate(async()=>{
    const progress=await fetch('/api/v5/rockdev/detector/progress',{credentials:'same-origin',cache:'no-store'});
    const data=await progress.json();
    const feedback=await fetch('/api/v5/rockdev/detector/feedback',{credentials:'same-origin',cache:'no-store'});
    const accounts=await fetch('/platform-api/v1/applications/rockdev/provider-accounts/cesium-ion',{credentials:'same-origin',cache:'no-store'});
    return {progress:progress.status,scans:data.scans,feedback:feedback.status,accounts:accounts.status};
  });
  assert.equal(status.progress,200);assert.equal(status.feedback,args.role==='admin'?200:403);
  assert.equal(status.accounts,args.role==='admin'?200:403);
  record('public-progress-and-role-boundary',status);
  await page.screenshot({path:join(args.output,'map-2d.png')});
  stage='cesium-3d-and-return';
  const summary=page.locator('.rockdev-map-legend > summary');
  if(!await summary.evaluate(el=>el.parentElement.open))await summary.click();
  const toggle=page.getByRole('switch',{name:'Enable Cesium 3D view',exact:true});
  assert(await toggle.isEnabled());await toggle.click();
  await page.getByLabel('Cesium 3D map canvas',{exact:true}).waitFor({state:'visible',timeout:60000});
  record('cesium-canvas-visible');
  await page.getByText('Loading Cesium 3D…',{exact:true}).waitFor({state:'hidden',timeout:60000});
  await page.waitForFunction(()=>document.querySelector('.cesium-widget-credits')?.textContent.includes('Google'),{},{timeout:60000});
  assert.equal(await page.evaluate(()=>crossOriginIsolated),true);
  await page.waitForTimeout(2500);
  assert.equal(await toggle.isChecked(),true,'3D must not silently fall back');
  assert.equal(await page.getByLabel('Cesium 3D map canvas',{exact:true}).isVisible(),true);
  assert.equal(await page.locator('.cesium-widget-credits').isVisible(),true);
  const creditsClear=await page.evaluate(()=>{
    const credits=document.querySelector('.cesium-viewer-bottom').getBoundingClientRect();
    const footer=document.querySelector('.map-edge-attribution')?.getBoundingClientRect();
    return credits.width>0&&credits.height>0&&(!footer||credits.bottom<=footer.top);
  });assert(creditsClear,'Provider credits must remain above the workspace attribution footer');
  assert(tileResults.some(r=>r.kind==='tile'&&r.status===200),'Real Google mesh requests must succeed');
  record('live-google-stream-ready');
  await page.screenshot({path:join(args.output,'map-3d.png'),timeout:20000});
  await toggle.click();await page.locator('.site-map .maplibregl-canvas').waitFor({state:'visible',timeout:45000});
  await page.waitForTimeout(1000);assert(Math.abs(camera()[2]-before[2])<0.1,`Camera zoom changed from ${before[2]} to ${camera()[2]}`);
  record('cesium-3d-and-return',{zoomPreserved:true,attributionVisible:true,isolationPreserved:true});
  const waitForToggle=async(enabled)=>{
    const deadline=Date.now()+25000;
    while(Date.now()<deadline){if(await toggle.isEnabled()===enabled)return;await page.waitForTimeout(250);}
    assert.equal(await toggle.isEnabled(),enabled,`3D toggle did not become ${enabled?'enabled after recovery':'disabled while offline'}`);
  };
  stage='offline-disable';await context.setOffline(true);await waitForToggle(false);
  record('offline-disable',{navigatorOnline:await page.evaluate(()=>navigator.onLine)});
  stage='network-recovery';await context.setOffline(false);await waitForToggle(true);
  record('offline-and-network-recovery',{mapStateRetained:!!camera()});
  assert.deepEqual(errors,[]);assert.deepEqual(blockedWrites,[]);
}catch(error){
  let diagnostic=String(error.message??'').split('\n')[0];
  for(const secret of Object.values(credential??{}))if(typeof secret==='string'&&secret)diagnostic=diagnostic.replaceAll(secret,'[private]');
  diagnostic=diagnostic.replace(/https?:\/\/[^\s)]+/gu,value=>{try{const u=new URL(value);return u.origin+u.pathname;}catch{return '[URL]';}}).slice(0,240);
  failed=true;checks.push({name:stage,passed:false,error:error.name,diagnostic});
  if(page)checks.push({name:'failure-location',passed:false,detail:await page.evaluate(()=>({origin:location.origin,path:location.pathname,
    forms:[...document.forms].map(f=>f.id),canvas:document.querySelectorAll('canvas').length,
    inputs:[...document.querySelectorAll('input')].map(e=>({id:e.id,name:e.name,type:e.type}))})).catch(()=>({unavailable:true}))});
  if(authenticated)checks.push({name:'scene-diagnostics',passed:false,detail:await page.evaluate(()=>{
    const host=document.querySelector('.cesium-map-host'),canvas=host?.querySelector('canvas');
    let fiber=host?.[Object.keys(host).find(k=>k.startsWith('__reactFiber'))];
    for(;fiber;fiber=fiber.return)for(let h=fiber.memoizedState;h&&typeof h==='object';h=h.next){
      const v=h.memoizedState?.current;
      try{if(v?.scene?.canvas===canvas&&typeof v.isDestroyed==='function'){
        const tiles=[];for(let i=0;i<v.scene.primitives.length;i++){const p=v.scene.primitives.get(i);if(p.statistics)tiles.push({loaded:p.tilesLoaded,show:p.show,selected:p.statistics.selected,pending:p.statistics.numberOfPendingRequests,processing:p.statistics.numberOfTilesProcessing,imagery:p.imageryLayers?.length});}
        return {camera:v.camera.positionCartographic,pitch:v.camera.pitch,loop:v.useDefaultRenderLoop,hidden:document.hidden,tiles,
          surface:!!v.scene.pickPosition({x:canvas.clientWidth/2,y:canvas.clientHeight/2}),
          loading:[...document.querySelectorAll('[role=status]')].map(n=>n.textContent).filter(s=>s.includes('Cesium'))};
      }}catch{}
    }return {found:false};
  }).catch(()=>({unavailable:true}))});
  // Never capture the login form or include Playwright's credential-bearing call log.
  if(authenticated&&new URL(page.url()).origin===origin)
    await page.screenshot({path:join(args.output,'failure.png'),timeout:10000}).catch(()=>{});
}finally{
  await context?.close().catch(()=>{});await browser?.close().catch(()=>{});
  const report={browser:args.browser,role:args.role,mobile,authenticated,failed,checks,errors,blockedWrites,
    mapRuntimeRequests,tileResults:tileResults.reduce((counts,r)=>{const key=r.kind+':'+r.status;counts[key]=(counts[key]??0)+1;return counts;},{}),assetFailures,
    fieldWrites:0,fixtureResponses:false};
  await writeFile(join(args.output,'report.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify(report));if(failed)process.exitCode=1;
}

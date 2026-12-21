#!/usr/bin/env node
// Public product UI with native browser storage; optional candidate assets are explicit.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {copyFile,mkdir,open,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {chromium,firefox} from 'playwright-core';
import sharp from 'sharp';
import {createCandidateUiProxy} from './live-candidate-ui-proxy.mjs';
const run=promisify(execFile),origin='https://rockdev.topomare.de',options={};
for(let i=2;i<process.argv.length;i+=2){const name=process.argv[i]?.replace(/^--/u,''),value=process.argv[i+1];
 if(!['browser','credentials','output','candidate-ui','place','problem','role','mobile','imagery','omit-imagery','rock-types','resume-area','retry-area','resume-draft','pack','read-only','import-pack','lose-commit-ack','duplicate-tabs'].includes(name)||!value||options[name])throw Error('Invalid option');options[name]=value;}
assert.ok(['chromium','firefox'].includes(options.browser));assert.ok(['viewer','contributor_a','contributor_b'].includes(options.role));
assert.ok(!options['read-only']||options['read-only']==='true');assert.equal(options.role==='viewer',!!options['read-only']);
for(const name of ['credentials','output'])assert.ok(options[name]?.startsWith('/')&&options[name]===resolve(options[name]));
if(options['candidate-ui'])assert.ok(options['candidate-ui'].startsWith('/')&&options['candidate-ui']===resolve(options['candidate-ui']));
if(options['lose-commit-ack'])assert.ok(options['candidate-ui'],'Lost acknowledgement injection requires the explicit candidate proxy');
for(const name of ['place','problem'])assert.match(options[name]??'',/^[a-f0-9-]{36}$/u);
assert.ok(!options.mobile||options.mobile==='true');
assert.ok(!options.imagery||options.imagery==='true');
assert.ok(!options['omit-imagery']||options['omit-imagery']==='true');
assert.ok(!(options.imagery&&options['omit-imagery']));
assert.ok(!options['rock-types']||options['rock-types']==='true');
for(const name of ['resume-area','retry-area']){assert.ok(!options[name]||options[name]==='true');if(options[name])assert.match(options.pack??'',/^[a-f0-9-]{36}$/u);}
assert.ok(!(options['resume-area']&&options['retry-area']));assert.ok(!(options['retry-area']&&options['resume-draft']));process.umask(0o077);
for(const name of ['lose-commit-ack','duplicate-tabs','resume-draft'])assert.ok(!options[name]||options[name]==='true');
const resumed=!!(options['resume-area']||options['retry-area']||options['resume-draft']);
if(options['import-pack']){assert.ok(options['import-pack'].startsWith('/')&&resolve(options['import-pack'])===options['import-pack']);assert.ok(!options['resume-area']&&!options['retry-area']);}
await mkdir(options.output,{mode:0o700,...(resumed?{recursive:true}:{})});
const handle=await open(join(options.credentials,options.role+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW);let credential;
try{const s=await handle.stat();assert.ok(s.isFile()&&s.nlink===1&&(s.mode&0o077)===0&&s.uid===process.geteuid()&&s.size<=4096);credential=JSON.parse(await handle.readFile('utf8'));}finally{await handle.close();}
assert.equal(credential.issuer,'https://auth.topomare.de/realms/topomare');
function totp(seed){const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,acc=0;
 for(const c of seed.replace(/=+$/u,'').toUpperCase()){const n=abc.indexOf(c);if(n<0)throw Error('Invalid machine credential');acc=(acc<<5)|n;bits+=5;if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}}
 const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));const digest=createHmac('sha1',Buffer.from(bytes)).update(count).digest(),offset=digest.at(-1)&15;return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');}
if(resumed)await copyFile(join(options.output,'report.json'),join(options.output,'report-before-resume-'+Date.now()+'.json'));
const proxy=options['candidate-ui']?await createCandidateUiProxy({root:options['candidate-ui'],privateDir:options.output,
 loseOfflineCommitAcknowledgement:!!options['lose-commit-ack'],
 onOfflineBatchResponse:({status,body,dropped,...metadata})=>{
  networkFaultEvidence.push({status,jsonReceipt:body?.schemaVersion===9,dropped,...metadata});
  if(dropped)lostCommitAck={batchId:body.batchId,operationIds:body.results.map(result=>result.operationId)};
  else rememberReceipt(body);
 }}):undefined;
const profile=join(options.output,'.profile');await mkdir(profile,{mode:0o700,...(resumed?{recursive:true}:{})});
if(options.browser==='firefox'&&proxy){
 if(!resumed)await run('certutil',['-N','--empty-password','-d','sql:'+profile]);if(resumed)await run('certutil',['-D','-d','sql:'+profile,'-n','Rockdev candidate static CA']);await run('certutil',['-A','-d','sql:'+profile,'-n','Rockdev candidate static CA','-t','C,,','-i',proxy.certificate]);
}
const type=options.browser==='chromium'?chromium:firefox;
const launch=async(offline=false)=>{
 const c=await type.launchPersistentContext(profile,{headless:true,offline,acceptDownloads:false,...(proxy?{proxy:{server:proxy.server}}:{}),
  viewport:options.mobile?{width:390,height:844}:{width:1440,height:900},
  ...(options.mobile?{hasTouch:true,isMobile:options.browser==='chromium'}:{}),
  // This Firefox build omits storage from Juggler's permission manager.
  // Approve its native permission prompt in this isolated test profile.
  ...(options.browser==='firefox'?{firefoxUserPrefs:{'permissions.default.persistent-storage':1}}:{}),
  ...(options.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage',...(proxy?['--ignore-certificate-errors']:[])],...(proxy?{ignoreHTTPSErrors:true}:{})}:{}),});
 if(options.browser==='chromium'){const session=await c.newCDPSession(c.pages()[0]);await session.send('Browser.grantPermissions',{origin,permissions:['durableStorage']});}
 return c;
};
let context=await launch(!!options['resume-draft']),page=context.pages()[0],stage='login',failure;
const events=[],receipts=[],requests=[],errors=[],serviceWorkerDiagnostics=[];
context.on('console',message=>{if(message.type()==='error'&&/(?:service.?worker|precache)/iu.test(message.text()))
 serviceWorkerDiagnostics.push({message:message.text().replace(/https?:\/\/\S+/gu,value=>{try{const u=new URL(value);return u.origin+u.pathname;}catch{return '[url]';}}).slice(0,400)});});
let lostCommitAck,duplicatePage,retainedBatchId;
const networkFaultEvidence=[];
function rememberReceipt(body){if(body?.schemaVersion!==9||typeof body.batchId!=="string"||!Array.isArray(body.results))return;
 receipts.push({batchId:body.batchId,stage:body.stage,replayed:body.replayed,
  results:body.results.map(r=>({operationId:r.operationId,status:r.status,reason:r.reason,recordId:r.recordId,assignedNumber:r.assignedNumber,drawingRevisionId:r.drawingRevisionId,stableCode:r.stableCode}))});
}
const recordPage=(target=page)=>{
 target.on('pageerror',error=>errors.push({name:error.name}));
 target.on('crash',()=>errors.push({name:'BrowserPageCrash'}));
 target.on('response',async response=>{const u=new URL(response.url());if(u.origin!==origin||!u.pathname.startsWith('/api/'))return;
  requests.push({method:response.request().method(),path:u.pathname,status:response.status()});
  if(u.pathname==='/api/v9/rockdev/offline/batches'&&response.ok()){
   const body=await response.json().catch(()=>null);rememberReceipt(body);
  }});
};recordPage();
const report=async()=>writeFile(join(options.output,'report.json'),JSON.stringify({browser:options.browser,mobile:!!options.mobile,events,receipts,requests,errors,serviceWorkerDiagnostics,failure,lostCommitAck,networkFaultEvidence,...(proxy?proxy.evidence():{candidateStaticProxy:false,publicGatewayApis:true}),nativePersistence:true,manualCacheWrites:false,apiFixtures:false},null,2)+'\n',{mode:0o600});
async function step(name,action){stage=name;const start=performance.now();try{const detail=await action();events.push({name,passed:true,durationMs:Math.round(performance.now()-start),detail});console.log(JSON.stringify({step:name,passed:true}));return detail;}
 catch(error){events.push({name,passed:false,durationMs:Math.round(performance.now()-start)});throw error;}
 finally{await page.screenshot({path:join(options.output,String(events.length).padStart(3,'0')+'-'+name+'.png'),mask:[page.locator('#username,#password,#topomare-mfa-code,input[type="password"]')]}).catch(()=>undefined);await report();}}
const location=origin+'/?view=map&place='+options.place+'&tab=media&map=-9.087,38.443,17,0';
const pin='683921',name='Rockdev E2E offline route '+options.place.slice(0,8);
async function unlock(){await page.getByRole('heading',{name:'RockDev offline',exact:true}).waitFor({timeout:30000});await page.getByLabel('Offline PIN',{exact:true}).fill(pin);await page.getByRole('button',{name:'Unlock RockDev',exact:true}).click();await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});}
async function renderedOfflineMap(){
 const canvas=page.locator('.maplibregl-canvas').first();await canvas.waitFor({timeout:30000});
 for(let attempt=0;attempt<30;attempt++){
  const bytes=await canvas.screenshot(),{data,info}=await sharp(bytes).removeAlpha().raw().toBuffer({resolveWithObject:true});
  let changed=0;const colours=new Set();
  for(let offset=0;offset<data.length;offset+=info.channels){
   const [r,g,b]=data.subarray(offset,offset+3);
   if(Math.abs(r-232)+Math.abs(g-237)+Math.abs(b-233)>16){changed++;colours.add(`${r>>5},${g>>5},${b>>5}`);}
  }
  const fraction=changed/(info.width*info.height);
  if(fraction>.1&&colours.size>=8){await writeFile(join(options.output,'offline-map-pixels.png'),bytes,{mode:0o600});return {nonBackgroundFraction:fraction,colours:colours.size};}
  await page.waitForTimeout(1000);
 }
 throw Error('Cold offline map did not render saved map pixels');
}
// There is no Hide panel: on phones close the open sheet (a mode from its chrome, a tool or selection from its X) to reach the map controls.
async function closeMobilePanel(){
 const close=page.locator('#workspace-context .workspace-mode-close:visible, .workspace-detail-panel:not([hidden]) .workspace-panel-heading-actions [aria-label="Close selection"]:visible').first();
 if(!options.mobile||!await close.isVisible())return false;
 await close.click();await page.waitForFunction(()=>document.querySelector('#workspace-context')?.hidden===true);return true;
}
async function savedOrthophotosPaint(){
 const mobilePanelClosed=await closeMobilePanel();
 const summary=page.locator('.rockdev-map-legend > summary');await summary.waitFor();
 if(!await summary.evaluate(e=>e.parentElement.open))await summary.click();
 const rasters=page.locator('.legend-control-group > summary').filter({hasText:/^Imagery & geology$/u});await rasters.waitFor();
 if(!await rasters.evaluate(e=>e.parentElement.open))await rasters.click();
 const control=page.getByRole('switch',{name:'Show DGT orthophotos',exact:true});await control.waitFor();assert.equal(await control.isEnabled(),true);
 if(await control.getAttribute('aria-checked')==='true')await control.click();await summary.click();await page.waitForTimeout(1000);
 const canvas=page.locator('.maplibregl-canvas').first(),before=await canvas.screenshot();
 await writeFile(join(options.output,'offline-vector-baseline.png'),before,{mode:0o600});
 const baseline=await sharp(before).removeAlpha().raw().toBuffer({resolveWithObject:true});
 await summary.click();await control.click();assert.equal(await control.getAttribute('aria-checked'),'true');await summary.click();
 for(let attempt=0;attempt<30;attempt++){
  const bytes=await canvas.screenshot(),painted=await sharp(bytes).removeAlpha().raw().toBuffer({resolveWithObject:true});
  assert.deepEqual(painted.info,baseline.info);let changed=0;
  for(let i=0;i<painted.data.length;i+=3)if(Math.abs(painted.data[i]-baseline.data[i])+Math.abs(painted.data[i+1]-baseline.data[i+1])+Math.abs(painted.data[i+2]-baseline.data[i+2])>48)changed++;
  if(changed>10000){await writeFile(join(options.output,'offline-orthophotos-pixels.png'),bytes,{mode:0o600});
   return {networkDisabled:true,changedPixels:changed,savedImageryEnabled:true,...(mobilePanelClosed?{mobilePanelClosed:true}:{})};}
  await page.waitForTimeout(1000);
 }
 throw Error('Saved orthophotos did not paint with the network disabled');
}
async function savedRockTypesPaint(){
 await closeMobilePanel();
 const legend=page.locator('.rockdev-map-legend'),summary=legend.locator(':scope > summary');
 if(!await legend.evaluate(e=>e.open))await summary.click();
 const rasters=page.locator('.legend-control-group > summary').filter({hasText:/^Imagery & geology$/u});
 if(!await rasters.evaluate(e=>e.parentElement.open))await rasters.click();
 const control=page.getByRole('switch',{name:'Show Rock types',exact:true});assert.equal(await control.isEnabled(),true);
 if(await control.getAttribute('aria-checked')!=='true')await control.click();
 const tree=page.getByRole('region',{name:'Rock-type filters',exact:true}),canvas=page.locator('.maplibregl-canvas').first();
 await tree.getByRole('button',{name:'None',exact:true}).click();await summary.click();await page.waitForTimeout(1000);
 const before=await canvas.screenshot(),frame=await canvas.boundingBox(),camera=new URL(page.url()).searchParams.get('map');
 await summary.click();await tree.getByRole('button',{name:'All',exact:true}).click();await summary.click();
 const baseline=await sharp(before).removeAlpha().raw().toBuffer();let changed=0;
 for(let attempt=0;attempt<30;attempt++){
  const image=await canvas.screenshot(),after=await sharp(image).removeAlpha().raw().toBuffer();assert.equal(after.length,baseline.length);changed=0;
  for(let i=0;i<after.length;i+=3)if(Math.abs(after[i]-baseline[i])+Math.abs(after[i+1]-baseline[i+1])+Math.abs(after[i+2]-baseline[i+2])>48)changed++;
  if(changed>10000){await writeFile(join(options.output,'offline-rock-type-pixels.png'),image,{mode:0o600});break;}
  await page.waitForTimeout(1000);
 }
 assert.ok(changed>10000,'Saved rock types must paint visible map pixels');assert.deepEqual(await canvas.boundingBox(),frame);
 assert.equal(new URL(page.url()).searchParams.get('map'),camera);
 await summary.click();await page.getByRole('button',{name:'Inspect layer',exact:true}).click();await summary.click();
 await canvas.click({position:{x:frame.width/2,y:frame.height/2}});await summary.click();
 const inspection=page.getByLabel('Layer inspection',{exact:true});await inspection.waitFor();assert.match(await inspection.innerText(),/1:[\d,.]+/u);
 await summary.click();
 return {networkDisabled:true,changedPixels:changed,frozenOriginalScaleVisible:true,mapFrameAndCameraStable:true};
}
try{
 await step('public-login',async()=>{
  if(resumed){await page.goto(location,{waitUntil:'domcontentloaded'});
   await page.locator('nav[aria-label="Views"],a[href*="/platform-api/v1/auth/login"],[data-ui=card]:has(h2)').first().waitFor({timeout:45000});
   if(await page.getByRole('heading',{name:'RockDev offline',exact:true}).isVisible()){
    await unlock();return {resumedProfile:true,nativeOfflineUnlock:true};
   }
   if(await page.getByRole('navigation',{name:'Views'}).isVisible())return {liveSession:true,resumedProfile:true};}
  await page.goto(location,{waitUntil:'domcontentloaded'});await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();
  await page.locator('#username,nav[aria-label="Views"]').first().waitFor({timeout:45000});
  if(await page.getByRole('navigation',{name:'Views'}).isVisible())return {liveSession:true,resumedMachineSso:true};
  await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);await page.locator('#kc-login').click();
  await page.locator('#topomare-mfa-select-form').waitFor({timeout:30000});await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();await page.locator('#topomare-mfa-code').waitFor();
  await page.waitForTimeout(30300-Date.now()%30000);await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
  await page.waitForURL(url=>url.origin===origin,{waitUntil:'domcontentloaded',timeout:45000});await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});
  const returned=new URL(page.url()),camera=returned.searchParams.get('map')?.split(',').map(Number);
  const returnedToPlace=returned.searchParams.get('place')===options.place&&camera?.length===4&&
   Math.abs(camera[0]+9.087)<.00001&&Math.abs(camera[1]-38.443)<.00001&&Math.abs(camera[2]-17)<.00001;
  if(!returnedToPlace)await page.goto(location,{waitUntil:'domcontentloaded'});
  return {liveSession:true,loginReturnRetained:returnedToPlace};
 });
 await step('enroll-persistent-workspace',async()=>{
  // Resume through the product's update flow without clearing its durable drafts.
  const update=page.getByRole('button',{name:'Update Rockdev',exact:true});
  await page.getByRole('button',{name:/^(?:Update Rockdev|Offline)$/u}).first().waitFor({timeout:45000});
  if(await update.isVisible()){
   await update.click();await update.waitFor({state:'hidden',timeout:45000});
   await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});
  }
  if(options['omit-imagery']){
   const legend=page.locator('.rockdev-map-legend'),summary=legend.locator(':scope > summary');
   if(!await legend.evaluate(e=>e.open))await summary.click();
   const rasters=page.locator('.legend-control-group > summary').filter({hasText:/^Imagery & geology$/u});
   if(!await rasters.evaluate(e=>e.parentElement.open))await rasters.click();
   const imagery=page.getByRole('switch',{name:'Show DGT orthophotos',exact:true});
   if(await imagery.getAttribute('aria-checked')==='true')await imagery.click();
   assert.equal(await imagery.getAttribute('aria-checked'),'false');
   await summary.click();
  }
  await page.getByRole('tab',{name:'Photos & Topos',exact:true}).waitFor({timeout:45000});await page.waitForTimeout(400);
  const before=new URL(page.url());
  await page.getByRole('button',{name:'Offline',exact:true}).click();
  const panel=page.getByRole('region',{name:'Offline',exact:true});
  if(resumed)await panel.locator('button').filter({hasText:/^(?:Unlock offline workspace|Lock)$/u}).first().waitFor();
  else await panel.getByRole('button',{name:'Enable offline access',exact:true}).waitFor();
  await panel.getByRole('button',{name:'Back',exact:true}).click();await page.getByRole('tab',{name:'Photos & Topos',exact:true}).waitFor();
  const after=new URL(page.url());assert.equal(after.searchParams.get('place'),options.place);assert.equal(after.searchParams.get('map'),before.searchParams.get('map'));
  await page.getByRole('button',{name:'Offline',exact:true}).click();
  if(options['resume-draft'])await context.setOffline(true);
  if(resumed){
   if(await panel.getByRole('button',{name:'Unlock offline workspace',exact:true}).isVisible()){
    await panel.getByRole('button',{name:'Unlock offline workspace',exact:true}).click();const dialog=page.getByRole('dialog',{name:'Unlock offline workspace',exact:true});await dialog.getByLabel('6–12 digit PIN',{exact:true}).fill(pin);await dialog.getByRole('button',{name:'Unlock',exact:true}).click();
   }
  }else{
  await panel.getByRole('button',{name:'Enable offline access',exact:true}).click();
  const dialog=page.getByRole('dialog',{name:'Enable RockDev offline access'});await dialog.getByLabel('6–12 digit PIN',{exact:true}).fill(pin);await dialog.getByLabel('Confirm PIN',{exact:true}).fill(pin);await dialog.getByRole('button',{name:'Encrypt workspace',exact:true}).click();}
  await page.getByText('Encrypted workspace unlocked',{exact:true}).waitFor({timeout:60000});
  const persisted=await page.evaluate(()=>navigator.storage.persisted());assert.equal(persisted,true);
  const workers=await page.evaluate(async()=>({controlled:!!navigator.serviceWorker.controller,
   registrations:(await navigator.serviceWorker.getRegistrations()).map(r=>({active:r.active?.state,waiting:r.waiting?.state,installing:r.installing?.state}))}));
  serviceWorkerDiagnostics.push(workers);console.log(JSON.stringify({phase:'encrypted-workspace-unlocked',persisted,...workers}));
  await page.waitForFunction(()=>!!navigator.serviceWorker.controller,undefined,{timeout:45000});
  return {signedLivePermit:true,persisted};
 });
 if(options['read-only']){
  await step('viewer-cold-offline-workspace',async()=>{
   await page.getByRole('region',{name:'Offline',exact:true}).getByRole('button',{name:'Back',exact:true}).click();
   await context.setOffline(true);await page.reload({waitUntil:'domcontentloaded'});await unlock();
   await page.getByRole('tab',{name:'Photos & Topos',exact:true}).waitFor({timeout:30000});
   assert.equal(new URL(page.url()).searchParams.get('place'),options.place);
   const propose=page.getByRole('button',{name:'Propose',exact:true});
   assert.ok(await propose.count()===0||await propose.isDisabled());
   return {nativeOfflineNavigation:true,selectedPlaceRetained:true,authoringDenied:true};
  });
 }else{
 if(options['resume-draft']){
  await step('resume-durable-offline-draft',async()=>{
   await page.getByRole('region',{name:'Offline',exact:true}).getByRole('button',{name:'Back',exact:true}).click();
   await context.setOffline(true);await page.reload({waitUntil:'domcontentloaded'});await unlock();
   await page.getByRole('button',{name:'Open saved photo',exact:true}).first().click();await page.getByText(/^(?:Drawing saved on device|Verified drawing)$/u).waitFor();
   return {originalDraftRetained:true,nativeOfflineNavigation:true};
  });
 }else{
 await step('prepare-and-save-area-with-photos',async()=>{
  const area=page.locator('.offline-area-flow').last();
  const openAdvanced=async()=>{const header=area.getByRole('button',{name:'Advanced',exact:true});if(await header.getAttribute('aria-expanded')!=='true')await header.click();};
  const refreshCount=requests.filter(r=>r.path==='/api/v12/rockdev/offline/workspace'&&r.status===200).length;
  if(options['import-pack']){
   await openAdvanced();await area.locator('input[type="file"]').setInputFiles(options['import-pack']);
   await Promise.race([area.getByText('Available offline',{exact:true}).first().waitFor({timeout:180000}),
    area.locator('[data-ui=alert][data-type=error]').waitFor({timeout:180000}).then(async()=>{throw Error('Map import rejected: '+(await area.locator('[data-ui=alert][data-type=error]').innerText()).slice(0,200));})]);
   await area.getByRole('button',{name:'Save or resume protected photos for this area',exact:true}).click();
   await area.getByText(/protected photos checked/u).waitFor({timeout:180000});
   assert.ok(requests.filter(r=>r.path==='/api/v12/rockdev/offline/workspace'&&r.status===200).length>refreshCount);
   return {importedPublishedBundle:true,refreshedLiveWorkspace:true};
  }
  await openAdvanced();await area.getByRole('spinbutton').fill('17');await area.getByRole('spinbutton').press('Tab');await area.getByRole('checkbox',{name:'Also save protected photos (can be large)'}).check();
  let pack,previousTerminalPack;
  if(options['retry-area']){
   previousTerminalPack=await page.evaluate(async id=>{const response=await fetch('/api/v8/rockdev/map-packs/'+id,{credentials:'same-origin',cache:'no-store'});if(!response.ok)return null;const value=await response.json();return {packId:value.packId,state:value.state,failureCode:value.failureCode};},options.pack);
   assert.equal(previousTerminalPack?.packId,options.pack);assert.ok(['FAILED','EXPIRED'].includes(previousTerminalPack.state));
  }
  if(options['resume-area']){pack=await page.evaluate(id=>{for(const key of Object.keys(localStorage)){if(key.startsWith('rockdev-area-flow-v2:')){const value=JSON.parse(localStorage.getItem(key))?.status;if(value?.packId===id)return value;}}return null;},options.pack);assert.ok(pack);}else{
  const request=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v8/rockdev/map-packs'&&r.request().method()==='POST',{timeout:30000});await area.getByRole('button',{name:'Save area offline',exact:true}).click();const response=await request;assert.ok(response.ok());
  const selection=response.request().postDataJSON();assert.equal(selection.schemaVersion,8);
  assert.equal(Object.hasOwn(selection,'includeRouting'),false,'Version 8 must omit includeRouting');
  if(options['omit-imagery'])assert.ok(!selection.sourceIds.includes('ortofotos'));
  // Observe the status consumed by the native UI. Chromium can discard the
  // response body before CDP reads it during large background map requests.
  await page.waitForFunction(id=>Object.keys(localStorage).some(key=>{
   if(!key.startsWith('rockdev-area-flow-v2:'))return false;
   const value=JSON.parse(localStorage.getItem(key));return value?.request?.requestId===id&&!!value.status?.packId;
  }),selection.requestId,{timeout:30000});
  pack=await page.evaluate(id=>{for(const key of Object.keys(localStorage)){
   if(key.startsWith('rockdev-area-flow-v2:')){const value=JSON.parse(localStorage.getItem(key));if(value?.request?.requestId===id)return value.status;}
  }return null;},selection.requestId);}
  assert.equal(pack.schemaVersion,8);
  if(previousTerminalPack){assert.notEqual(pack.packId,previousTerminalPack.packId);
   await area.locator('[data-ui=alert][data-type=error]').waitFor({state:'hidden',timeout:30000});}
  // Real packs verify the national archive at a paced rate and yield the
  // shared work lane between files. Queue delay can exceed an hour;
  // a terminal pack failure still rejects immediately.
  const preparationTimeout=90*60*1000;
  // Save area offline continues from preparation into download, verification and photos without further input.
  await Promise.race([area.locator('[data-ui=alert][data-type=success]').getByText('Available offline',{exact:true}).waitFor({timeout:preparationTimeout}),
   area.locator('[data-ui=alert][data-type=error]').waitFor({timeout:preparationTimeout}).then(()=>{throw Error('The map pack reached a terminal state before saving');})]);
  await area.getByText(/protected photos checked/u).waitFor({timeout:180000});
  assert.ok(requests.filter(r=>r.path==='/api/v12/rockdev/offline/workspace'&&r.status===200).length>refreshCount);
  const manifest=await page.evaluate(async id=>{
   const root=await navigator.storage.getDirectory(),directory=await root.getDirectoryHandle('rockdev-map-packs-v1');
   let file;
   for await(const [name,handle] of directory.entries())if(name.endsWith(`-${id}.part`)&&handle.kind==='file')file=await handle.getFile();
   if(!file)throw Error('Saved v8 map bundle is absent');
   const header=new Uint8Array(await file.slice(0,512).arrayBuffer());
   const length=Number.parseInt(new TextDecoder().decode(header.slice(124,136)).replace(/\0.*$/u,'').trim(),8);
   if(!Number.isSafeInteger(length)||length<2||length>8*1024**2)throw Error('Invalid map manifest size');
   return JSON.parse(await file.slice(512,512+length).text());
  },pack.packId);
  assert.equal(manifest.schemaVersion,8);assert.equal(manifest.plan.request.schemaVersion,8);
  assert.equal(Object.hasOwn(manifest.plan.request,'includeRouting'),false);
  assert.equal(Object.hasOwn(manifest.plan.catalog,'trailRoutingGraph'),false);
  assert.ok(manifest.files.length>0&&manifest.files.every(file=>file.kind!=='ROUTING'&&!/routing/iu.test(file.path)));
  assert.ok(requests.every(request=>!/(?:national-routing|trail-routing|\/routing\/)/u.test(request.path)));
  return {packId:pack.packId,bounds:pack.bounds,schemaVersion:manifest.schemaVersion,files:manifest.files.length,routingFiles:0,...(previousTerminalPack?{previousTerminalPack}: {})};
 });
 await step('disable-network-and-cold-reload',async()=>{await page.getByRole('region',{name:'Offline',exact:true}).getByRole('button',{name:'Back',exact:true}).click();await context.setOffline(true);await page.reload({waitUntil:'domcontentloaded'});await unlock();return {nativeOfflineNavigation:true,mapPixels:await renderedOfflineMap()};});
 if(options.imagery)await step('saved-orthophotos-paint-offline',savedOrthophotosPaint);
 if(options['rock-types'])await step('saved-rock-types-paint-offline',savedRockTypesPaint);
 await step('draw-numbered-problem-offline',async()=>{
  await page.getByRole('button',{name:'Open saved photo',exact:true}).first().click();await page.getByRole('button',{name:'Draw a problem on device',exact:true}).first().click();
  const surface=page.getByRole('application',{name:'Photo markup drawing surface'});
  if(options.mobile&&options.browser==='chromium'){
   await surface.scrollIntoViewIfNeeded();
   const box=await surface.boundingBox();assert.ok(box);const touch=await context.newCDPSession(page);
   const point=(x,y)=>[{x:box.x+box.width*x,y:box.y+box.height*y,id:1,radiusX:1,radiusY:1}];
   await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:point(.35,.7)});
   for(const [x,y] of [[.4,.6],[.45,.5],[.5,.4],[.55,.3]])await touch.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:point(x,y)});
   await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await touch.detach();
   await page.getByRole('button',{name:'Undo stroke',exact:true}).waitFor();
   assert.equal(await page.getByRole('button',{name:'Undo stroke',exact:true}).isEnabled(),true);
  }else{await surface.focus();await surface.press('Enter');await surface.press('Shift+ArrowRight');await surface.press('Shift+ArrowUp');await surface.press('Enter');await surface.press('Escape');}
  await page.getByLabel('Problem name',{exact:true}).fill(name);await page.getByLabel('Font grade',{exact:true}).fill('4');await page.getByLabel('Problem description',{exact:true}).fill('ROCKDEV E2E TEST ROUTE. Offline capture from lower centre to upper right.');await page.getByRole('button',{name:'Save drawing on device',exact:true}).click();
  await page.getByText('Drawing saved on device',{exact:true}).waitFor();const number=page.getByRole('img',{name:'Provisional problem drawing',exact:true}).locator('text');const box=await number.boundingBox();assert.ok(box&&box.height>=16&&box.height<=40);
  return {capture:options.mobile?'native touch':'keyboard',numberHeight:box.height};
 });
 await step('remove-area-retain-draft-and-restart',async()=>{
  await page.getByRole('button',{name:'Offline',exact:true}).click();await page.getByRole('button',{name:'Remove area',exact:true}).first().click();await page.getByRole('button',{name:'Remove area',exact:true}).waitFor({state:'hidden'});
  await context.close();context=await launch(true);page=context.pages()[0];recordPage();await page.goto(location,{waitUntil:'domcontentloaded'});await unlock();await page.getByRole('button',{name:'Open saved photo',exact:true}).first().click();await page.getByText('Drawing saved on device',{exact:true}).waitFor();
  return {browserRestart:true,areaRemoved:true,draftRetained:true};
 });
 }
 await step('reconnect-through-native-replay',async()=>{
  if(options['duplicate-tabs']){
   duplicatePage=await context.newPage();recordPage(duplicatePage);await duplicatePage.goto(location,{waitUntil:'domcontentloaded'});
   await duplicatePage.getByRole('heading',{name:'RockDev offline',exact:true}).waitFor({timeout:30000});await duplicatePage.getByLabel('Offline PIN',{exact:true}).fill(pin);
   await duplicatePage.getByRole('button',{name:'Unlock RockDev',exact:true}).click();await duplicatePage.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});
  }
 // The proxy loses one real commit response below the browser's service worker.
  await context.setOffline(false);
  if(options['resume-draft']){
   // A prior browser may already have persisted its terminal receipt. Read its
   // original identity from the product UI and query the public status API.
   await page.getByRole('button',{name:'Offline',exact:true}).click();
   await page.getByRole('region',{name:'Offline',exact:true}).getByRole('button',{name:'Queue and receipts',exact:true}).click();
   const queue=page.getByRole('region',{name:'Offline queue and receipts',exact:true});
   await queue.locator('[data-ui=collapse-header]').first().click();
   const text=await queue.locator('[data-ui=descriptions] dl > div').filter({hasText:'Batch'}).first().innerText();
   retainedBatchId=text.match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/u)?.[0];assert.ok(retainedBatchId);
  }
  for(let i=0;i<120;i++){const applied=receipts.flatMap(r=>r.results??[]).find(r=>r.status==='APPLIED'&&r.assignedNumber&&r.drawingRevisionId);if(applied){
   if(options['lose-commit-ack']){assert.ok(lostCommitAck);assert.ok(receipts.some(r=>r.batchId===lostCommitAck.batchId&&r.replayed&&r.stage==='COMMITTED'));}
   if(!options['resume-draft']){
    await page.getByRole('button',{name:'Offline',exact:true}).click();
    await page.getByRole('region',{name:'Offline',exact:true}).getByRole('button',{name:'Queue and receipts',exact:true}).click();
   }
   const queue=page.getByRole('region',{name:'Offline queue and receipts',exact:true});
   await queue.getByText('Saved in Rockdev',{exact:true}).waitFor({timeout:30000});
   if(!options['resume-draft'])await queue.locator('[data-ui=collapse-header]').first().click();
   const committedBatch=receipts.find(receipt=>receipt.results.some(result=>result.operationId===applied.operationId));
   await queue.getByText(committedBatch.batchId,{exact:true}).waitFor();
   await queue.getByText('APPLIED',{exact:true}).waitFor();
   return {...applied,duplicateTabs:!!duplicatePage,lostCommitAcknowledgement:!!lostCommitAck,
    browserRetainedVerifiedReceipt:true};
  }const rejected=receipts.flatMap(r=>r.results??[]).find(r=>r.status==='REJECTED');
  if(rejected)throw Error('Offline replay rejected: '+rejected.reason);
  if(retainedBatchId&&i%5===0){
   const body=await page.evaluate(async id=>{const response=await fetch('/api/v9/rockdev/offline/batches/'+id,
    {credentials:'same-origin',cache:'no-store'});return response.ok?response.json():null;},retainedBatchId).catch(()=>null);
   rememberReceipt(body);
  }
  await page.waitForTimeout(2000);}
  throw Error('Offline drawing did not reach an attributed verified native revision');
 });
 await step('verify-persisted-native-photo',async()=>{
  const result=receipts.flatMap(r=>r.results??[]).find(r=>r.status==='APPLIED'&&r.assignedNumber&&r.drawingRevisionId);assert.ok(result);
  const value=await page.evaluate(async({placeId,problemId})=>{
   const response=await fetch('/api/v6/rockdev/places/'+placeId+'/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=false',{credentials:'same-origin',cache:'no-store'});if(!response.ok)return null;const body=await response.json();
   for(const photo of body.boulders?.flatMap(b=>b.photos??[])??[]){const problem=photo.drawing?.problems?.find(p=>p.id===problemId);if(problem)return {photoId:photo.id,revisionId:photo.currentPreviewRevisionId,problemId:problem.id,lineDrawn:problem.lineDrawn};}return null;
  },{placeId:options.place,problemId:result.recordId});assert.ok(value?.lineDrawn);assert.equal(value.revisionId,result.drawingRevisionId);
  await page.goto(location,{waitUntil:'domcontentloaded'});const preview=page.locator('.photo-card img.boulder-photo').first();await preview.waitFor({timeout:45000});await preview.evaluate(async e=>{await e.decode();if(!e.naturalWidth)throw Error('Native preview has no pixels');});await preview.screenshot({path:join(options.output,'verified-native-preview.png')});return value;
 });
 }
 assert.deepEqual(errors,[]);
}catch(error){failure={stage,name:error.name,message:error.message.slice(0,300)};process.exitCode=1;await report();}
finally{await context.close().catch(()=>undefined);await report();await proxy?.close();}
console.log(JSON.stringify({browser:options.browser,mobile:!!options.mobile,passed:!failure,events:events.length,...(failure?{failure}:{})}));

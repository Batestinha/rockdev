#!/usr/bin/env node
// Real public sessions, native persistent storage, product controls and public receipts.
import assert from 'node:assert/strict';
import {createHash,createHmac, randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,readFile,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium} from 'playwright-core';
import {createCandidateUiProxy} from './live-candidate-ui-proxy.mjs';
const startAddBoulder=async page=>{
  // Add opens a menu when several intents are permitted, or starts directly when only one is.
  await page.getByRole('button',{name:/^(Add|Add boulder)$/}).first().click();
  const item=page.getByRole('menuitem',{name:'Add boulder',exact:true});
  if(await item.waitFor({timeout:3000}).then(()=>true,()=>false))await item.click();
  await page.getByRole('heading',{name:'Add boulder',exact:true}).waitFor();
};
const choosePositionSource=async(page,label)=>page.locator('.create-location-card [data-ui=segmented]').getByText(label,{exact:true}).click();

const options={}, origin='https://rockdev.topomare.de';
for(let i=2;i<process.argv.length;i+=2){const key=process.argv[i]?.replace(/^--/u,''),value=process.argv[i+1];
 if(!['credentials','output','candidate-ui','place','photo','resume-photo','geotagged-photo'].includes(key)||!value||options[key])throw Error('Invalid option');options[key]=value;}
for(const key of ['credentials','output','candidate-ui'])assert.equal(resolve(options[key]),options[key]);
assert.match(options.place,/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/u);
if(options.photo)assert.equal(resolve(options.photo),options.photo);
assert.ok(!options['geotagged-photo']||options['geotagged-photo']==='true'&&options.photo);
assert.ok(!options['resume-photo']||options['resume-photo']==='true'&&options.photo);
process.umask(0o077);
if(options['resume-photo']){const previous=await readFile(join(options.output,'report.json'));await writeFile(join(options.output,'report-before-photo-resume-'+Date.now()+'.json'),previous,{mode:0o600});}
else {assert.equal(await stat(options.output).then(()=>true,()=>false),false);await mkdir(options.output,{mode:0o700});}
const events=[],receipts=[],errors=[],requests=[];let failure,originalBatchId,recoveryBatchId,outsidePlaceId,outsidePhotoId,a,b;
const proxy=await createCandidateUiProxy({root:options['candidate-ui'],privateDir:options.output,
 onOfflineBatchResponse:({body})=>{if(body?.schemaVersion===9&&Array.isArray(body.results))receipts.push({
  batchId:body.batchId,stage:body.stage,replayed:body.replayed,results:body.results.map(r=>({
   operationId:r.operationId,status:r.status,reason:r.reason,fieldRevision:r.fieldRevision,
   recordId:r.recordId,localPlaceId:r.localPlaceId,localPhotoId:r.localPhotoId,blobSha256:r.blobSha256,
   currentValue:r.currentValue,draftValue:r.draftValue}))});}});
const profile=join(options.output,'.profile-a'),pin='683921';
const location=`${origin}/?view=map&place=${options.place}&tab=overview&map=-9.087,38.443,17,0`;
const suffix=randomUUID().slice(0,6),deviceName=`Rockdev E2E offline recovery ${options.place.slice(0,8)} ${suffix}`,
 remoteName=`Rockdev E2E concurrent value ${options.place.slice(0,8)} ${suffix}`;
function totp(seed){const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let acc=0,bits=0;
 for(const c of seed.replace(/=+$/u,'').toUpperCase()){const n=abc.indexOf(c);assert.ok(n>=0);acc=(acc<<5)|n;bits+=5;
  if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}}
 const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
 const digest=createHmac('sha1',Buffer.from(bytes)).update(count).digest(),offset=digest.at(-1)&15;
 return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');}
async function credential(role){const handle=await open(join(options.credentials,role+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
 try{const s=await handle.stat();assert.ok(s.isFile()&&s.nlink===1&&s.uid===process.geteuid()&&(s.mode&0o077)===0&&s.size<=4096);
  const c=JSON.parse(await handle.readFile('utf8'));assert.equal(c.issuer,'https://auth.topomare.de/realms/topomare');return c;
 }finally{await handle.close();}}
function record(page){page.on('pageerror',e=>errors.push({name:e.name}));page.on('response',r=>{
 const u=new URL(r.url());if(u.origin===origin&&u.pathname.startsWith('/api/'))requests.push({path:u.pathname,status:r.status()});});}
async function launchA(offline=false){const context=await chromium.launchPersistentContext(profile,{headless:true,offline,
 executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage','--ignore-certificate-errors'],
 proxy:{server:proxy.server},ignoreHTTPSErrors:true,viewport:{width:1440,height:900}});
 const page=context.pages()[0];record(page);const cdp=await context.newCDPSession(page);
 await cdp.send('Browser.grantPermissions',{origin,permissions:['durableStorage']});return {context,page};}
async function login(page,role){const c=await credential(role);await page.goto(location,{waitUntil:'domcontentloaded'});
 await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();await page.locator('#username').fill(c.username);
 await page.locator('#password').fill(c.password);await page.locator('#kc-login').click();
 await page.locator('#topomare-mfa-select-form').waitFor({timeout:30000});await page.locator('input[name="method"][value="totp"]').check();
 await page.locator('#topomare-mfa-continue').click();await page.locator('#topomare-mfa-code').waitFor();
 await page.waitForTimeout(30300-Date.now()%30000);await page.locator('#topomare-mfa-code').fill(totp(c.totpSeed));
 await page.locator('#topomare-mfa-verify').click();await page.waitForURL(u=>u.origin===origin,{timeout:45000});
 await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});await page.goto(location,{waitUntil:'domcontentloaded'});
 await page.getByRole('tab',{name:'Overview',exact:true}).waitFor({timeout:45000});}
async function read(page){return page.evaluate(async place=>{const r=await fetch(`/api/v11/rockdev/collaboration/PLACE/${place}/NAME`,
 {credentials:'same-origin',cache:'no-store'});assertStatus(r.status);return r.json();function assertStatus(status){if(status!==200)throw Error('Field read unavailable');}},options.place);}
async function report(){await writeFile(join(options.output,'report.json'),JSON.stringify({events,receipts,errors,requests,failure,
 originalBatchId,recoveryBatchId,outsidePlaceId,outsidePhotoId,nativePersistence:true,manualCacheWrites:false,apiFixtures:false,...proxy.evidence()},null,2)+'\n',{mode:0o600});}
async function step(name,action,page=a.page){const start=performance.now();let passed=false,detail;
 try{detail=await action();passed=true;return detail;}finally{events.push({name,passed,durationMs:Math.round(performance.now()-start),detail});
 console.log(JSON.stringify({step:name,passed}));await page.screenshot({path:join(options.output,`${events.length}-${name}.png`),
 mask:[page.locator('#username,#password,#topomare-mfa-code,input[type="password"]')]}).catch(()=>{});await report();}}
async function unlock(){await a.page.getByRole('heading',{name:'RockDev offline',exact:true}).waitFor({timeout:30000});
 await a.page.getByLabel('Offline PIN',{exact:true}).fill(pin);await a.page.getByRole('button',{name:'Unlock RockDev',exact:true}).click();
 await a.page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});}
async function queue(){await a.page.getByRole('button',{name:'Offline',exact:true}).click();
 await a.page.getByRole('region',{name:'Offline',exact:true}).getByRole('button',{name:'Queue and receipts',exact:true}).click();
 const q=a.page.getByRole('region',{name:'Offline queue and receipts',exact:true});await q.waitFor({state:'visible'});return q;}
async function waitReceipt(predicate){for(let i=0;i<90;i++){const value=receipts.find(predicate);if(value)return value;await a.page.waitForTimeout(1000);}
 throw Error('Expected offline receipt was not observed');}
try{
 a=await launchA(!!options['resume-photo']);
 if(!options['resume-photo']){
 await step('public-login-and-enroll',async()=>{
  await login(a.page,'contributor_a');const current=await read(a.page);assert.match(current.value,/^Rockdev E2E /u);
  const update=a.page.getByRole('button',{name:'Update Rockdev',exact:true});
  await a.page.getByRole('button',{name:/^(?:Update Rockdev|Offline)$/u}).first().waitFor({timeout:45000});
  if(await update.isVisible()){await update.click();await update.waitFor({state:'hidden',timeout:45000});}
  await a.page.getByRole('button',{name:'Offline',exact:true}).click();
  await a.page.getByRole('region',{name:'Offline',exact:true}).getByRole('button',{name:'Enable offline access',exact:true}).click();
  const dialog=a.page.getByRole('dialog',{name:'Enable RockDev offline access',exact:true});
  await dialog.getByLabel('6–12 digit PIN',{exact:true}).fill(pin);await dialog.getByLabel('Confirm PIN',{exact:true}).fill(pin);
  await dialog.getByRole('button',{name:'Encrypt workspace',exact:true}).click();
  await a.page.getByText('Encrypted workspace unlocked',{exact:true}).waitFor({timeout:60000});
  assert.equal(await a.page.evaluate(()=>navigator.storage.persisted()),true);
  await a.page.evaluate(async()=>{await navigator.serviceWorker.ready;});await a.page.waitForFunction(()=>!!navigator.serviceWorker.controller);
  await a.page.getByRole('region',{name:'Offline',exact:true}).getByRole('button',{name:'Back',exact:true}).click();
  return {signedLivePermit:true,baseFieldRevision:current.fieldRevision};});
 await step('cold-offline-name-draft',async()=>{
  await a.context.setOffline(true);await a.page.reload({waitUntil:'domcontentloaded'});await unlock();
  await a.page.getByRole('button',{name:'Rename',exact:true}).click();const d=a.page.getByRole('dialog',{name:'Rename boulder',exact:true});
  await d.getByRole('textbox',{name:'Place name',exact:true}).fill(deviceName);
  await d.getByRole('button',{name:'Save name on device',exact:true}).click();
  await d.getByText('Name saved on this device',{exact:true}).waitFor();await d.getByRole('button',{name:'Close',exact:true}).last().click();
  const q=await queue();await q.getByText('Saved on device',{exact:true}).waitFor();await q.locator('[data-ui=collapse-header]').first().click();
  const text=await q.locator('[data-ui=descriptions] dl > div').filter({hasText:'Batch'}).first().innerText();
  originalBatchId=text.match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/u)?.[0];assert.ok(originalBatchId);
  await q.getByText(deviceName,{exact:true}).waitFor();return {originalBatchId,deviceName};});
 b={context:await chromium.launchPersistentContext(join(options.output,'.profile-b'),{headless:true,executablePath:'/usr/bin/chromium-browser',
  args:['--no-sandbox','--disable-dev-shm-usage'],viewport:{width:1440,height:900}})};b.page=b.context.pages()[0];record(b.page);
 await step('concurrent-connected-name-change',async()=>{
  await login(b.page,'contributor_b');await b.page.getByRole('button',{name:'Rename',exact:true}).click();
  const d=b.page.getByRole('dialog',{name:'Rename boulder',exact:true}),input=d.getByRole('textbox',{name:'Place name',exact:true});
  await input.click();await d.getByText('Editing',{exact:true}).waitFor();await input.fill(remoteName);
  await d.getByText('Saved · Mergin projection pending',{exact:true}).waitFor({timeout:30000});
  const field=await read(b.page);assert.equal(field.value,remoteName);await d.getByRole('button',{name:'Close',exact:true}).last().click();
  return {remoteName,fieldRevision:field.fieldRevision};},b.page);
 await step('stale-receipt-preserves-both-values',async()=>{
  await a.context.setOffline(false);
   if(options['resume-photo']){const response=await a.page.evaluate(async id=>{const r=await fetch('/api/v9/rockdev/offline/batches/'+id,{credentials:'same-origin',cache:'no-store'});if(!r.ok)throw Error('Original photo batch status unavailable');return r.json();},photoBatchId);
    assert.equal(response.schemaVersion,9);receipts.push({batchId:response.batchId,stage:response.stage,replayed:response.replayed,results:response.results.map(r=>({operationId:r.operationId,status:r.status,recordId:r.recordId,localPlaceId:r.localPlaceId,localPhotoId:r.localPhotoId,blobSha256:r.blobSha256}))});}
   const receipt=await waitReceipt(r=>r.batchId===originalBatchId&&r.results.some(x=>x.status==='STALE'));
  const result=receipt.results.find(x=>x.status==='STALE');assert.equal(result.currentValue,remoteName);assert.equal(result.draftValue,deviceName);
  const q=a.page.getByRole('region',{name:'Offline queue and receipts',exact:true});await q.getByText('Needs review',{exact:true}).waitFor({timeout:30000});
  await q.getByText(`Current: ${remoteName}`,{exact:true}).waitFor();await q.getByText(`Device draft: ${deviceName}`,{exact:true}).waitFor();
  return receipt;});
 await step('explicit-recovery-new-identity-and-mergin',async()=>{
  const q=a.page.getByRole('region',{name:'Offline queue and receipts',exact:true});await q.getByRole('button',{name:'Retry my saved value',exact:true}).click();
  const confirm=a.page.getByRole('tooltip');await confirm.getByText('Apply this saved change over the current value?',{exact:true}).waitFor();
  await confirm.getByRole('button',{name:'OK',exact:true}).click();
  const receipt=await waitReceipt(r=>r.batchId!==originalBatchId&&r.results.some(x=>x.status==='APPLIED'));recoveryBatchId=receipt.batchId;
  assert.notEqual(recoveryBatchId,originalBatchId);await q.getByText('Saved in Rockdev',{exact:true}).waitFor({timeout:30000});
  await q.getByText('Needs review',{exact:true}).waitFor();
  let field;for(let i=0;i<90;i++){field=await read(b.page);if(field.value===deviceName&&field.projection==='VERIFIED')break;await b.page.waitForTimeout(1000);}
  assert.equal(field.value,deviceName);assert.equal(field.projection,'VERIFIED');
  return {originalBatchId,recoveryBatchId,fieldRevision:field.fieldRevision,projection:field.projection};});
 await step('restart-offline-retains-original-and-recovery-receipts',async()=>{
  await a.context.close();a=await launchA(true);await a.page.goto(location,{waitUntil:'domcontentloaded'});await unlock();
  const q=await queue();await q.getByText('Needs review',{exact:true}).waitFor();await q.getByText('Saved in Rockdev',{exact:true}).waitFor();
  for(const item of await q.locator('[data-ui=collapse-item]').all())await item.locator('[data-ui=collapse-header]').click();
  await q.getByText(originalBatchId,{exact:true}).waitFor();await q.getByText(recoveryBatchId,{exact:true}).waitFor();
  await q.getByText('STALE',{exact:true}).waitFor();await q.getByText('APPLIED',{exact:true}).waitFor();
  return {nativeOfflineNavigation:true,originalBatchId,recoveryBatchId};});
 }else await step('reopen-original-offline-photo-journal',async()=>{await a.page.goto(location,{waitUntil:'domcontentloaded'});await unlock();return {originalProfile:true};});
 if(options.photo){
  let newName=`Rockdev E2E offline photo boulder ${suffix}`;
  const expectedSha=createHash('sha256').update(await readFile(options.photo)).digest('hex');
  let photoBatchId;
  if(!options['resume-photo'])await step('geotagged-boulder-and-photo-outside-saved-areas',async()=>{
   await a.page.getByRole('region',{name:'Offline queue and receipts',exact:true}).getByRole('button',{name:'Back',exact:true}).click();
   const panel=a.page.getByRole('region',{name:'Offline',exact:true});
   assert.equal(await panel.getByRole('button',{name:'Remove area',exact:true}).count(),0);
   await panel.getByRole('button',{name:'Back',exact:true}).click();
   await startAddBoulder(a.page);
   if(options['geotagged-photo']){
    await choosePositionSource(a.page,'Photo');const picker=a.page.waitForEvent('filechooser');
    await a.page.getByRole('button',{name:'Choose geotagged photo',exact:true}).click();
    await (await picker).setFiles(options.photo);
    await a.page.getByText('Photo GPS records the camera location.',{exact:false}).waitFor();
   }else await choosePositionSource(a.page,'Coordinates');
   const form=a.page.getByRole('region',{name:'Add boulder',exact:true});
   await form.getByLabel('Location name',{exact:true}).fill(newName);
   if(options['geotagged-photo']){
    assert.equal(Number(await form.getByLabel('Longitude',{exact:true}).inputValue()),-9.087);
    assert.equal(Number(await form.getByLabel('Latitude',{exact:true}).inputValue()),38.443);
   }else {await form.getByLabel('Longitude',{exact:true}).fill('-9.086');await form.getByLabel('Latitude',{exact:true}).fill('38.447');}
   await form.getByLabel('Working notes',{exact:true}).fill('ROCKDEV E2E TEST. Offline photo and geotagged draft outside saved map areas.');
   if(!options['geotagged-photo'])await form.getByLabel('Choose boulder photos',{exact:true}).setInputFiles(options.photo);
   await form.getByText('Ready to save',{exact:true}).waitFor();await form.getByRole('button',{name:'Create',exact:true}).click();
   await a.page.getByText('Geotagged Boulder queued for sync',{exact:true}).waitFor({timeout:30000});
   const device=a.page.getByRole('region',{name:newName,exact:true});await device.getByRole('button',{name:'Open device photo',exact:true}).click();
   const image=device.getByRole('img',{name:'Device photo '+options.photo.split('/').at(-1),exact:true});
   await image.evaluate(async(e,height)=>{await e.decode();if(e.naturalWidth!==1200||e.naturalHeight!==height)throw Error('Offline device photo is missing');},options['geotagged-photo']?900:800);
   await device.getByRole('button',{name:'Close',exact:true}).click();const q=await queue();
   const item=q.locator('[data-ui=collapse-item]').filter({hasText:newName});await item.locator('[data-ui=collapse-header]').click();
   const text=await item.locator('[data-ui=descriptions] dl > div').filter({hasText:'Batch'}).first().innerText();
   photoBatchId=text.match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/u)?.[0];assert.ok(photoBatchId);
   return {photoBatchId,newName,savedMapAreas:0,coordinates:options['geotagged-photo']?[-9.087,38.443]:[-9.086,38.447],expectedSha,photoGpsWorker:!!options['geotagged-photo']};
  });
  else await step('recover-original-photo-batch-identity',async()=>{const q=await queue();await q.waitFor({state:'visible'});
   const item=q.locator('[data-ui=collapse-item]').filter({hasText:'Rockdev E2E offline photo boulder'});
   newName=(await item.locator('[data-ui=collapse-header] :is([data-ui=text],[data-ui=title],[data-ui=paragraph],[data-ui=link])').first().innerText()).trim();
   await item.locator('[data-ui=collapse-header]').click();const text=await item.locator('[data-ui=descriptions] dl > div').filter({hasText:'Batch'}).first().innerText();
   photoBatchId=text.match(/[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}/u)?.[0];assert.ok(photoBatchId);return {photoBatchId,newName};});
  await step('restart-retains-new-boulder-and-protected-photo',async()=>{
   await a.context.close();a=await launchA(true);await a.page.goto(location,{waitUntil:'domcontentloaded'});await unlock();
   const q=await queue();const item=q.locator('[data-ui=collapse-item]').filter({hasText:newName});
   await item.locator('[data-ui=collapse-header]').click();await item.getByText(photoBatchId,{exact:true}).waitFor();
   await item.getByRole('button',{name:'Open device photo',exact:true}).click();
   await item.getByRole('img',{name:'Device photo '+options.photo.split('/').at(-1),exact:true}).evaluate(async e=>{
    await e.decode();if(e.naturalWidth!==1200)throw Error('Device photo did not survive restart');});
   return {photoBatchId,nativeOfflineNavigation:true,protectedPhotoRetained:true};
  });
  await step('reconnect-uploads-original-object-and-dependent-place',async()=>{
   await a.context.setOffline(false);
   if(options['resume-photo']){const response=await a.page.evaluate(async id=>{const r=await fetch('/api/v9/rockdev/offline/batches/'+id,{credentials:'same-origin',cache:'no-store'});if(!r.ok)throw Error('Original photo batch status unavailable');return r.json();},photoBatchId);
    assert.equal(response.schemaVersion,9);receipts.push({batchId:response.batchId,stage:response.stage,replayed:response.replayed,results:response.results.map(r=>({operationId:r.operationId,status:r.status,recordId:r.recordId,localPlaceId:r.localPlaceId,localPhotoId:r.localPhotoId,blobSha256:r.blobSha256}))});}
   const receipt=await waitReceipt(r=>r.batchId===photoBatchId&&r.results.length===2&&r.results.every(x=>x.status==='APPLIED'));
   const place=receipt.results.find(r=>r.localPlaceId),photo=receipt.results.find(r=>r.localPhotoId);
   assert.ok(place?.recordId&&photo?.recordId);assert.equal(photo.blobSha256,expectedSha);
   outsidePlaceId=place.recordId;outsidePhotoId=photo.recordId;
   if(options['geotagged-photo']){
    const position=await a.page.evaluate(async id=>{const r=await fetch('/api/v5/rockdev/places/'+id,{credentials:'same-origin',cache:'no-store'});
     if(!r.ok)throw Error('Saved position unavailable');return r.json();},outsidePlaceId);
    assert.equal(position.place.positionSource,'GPS');assert.deepEqual(position.place.location.coordinates,[-9.087,38.443]);
   }
   const media=await a.page.evaluate(async id=>{const r=await fetch(`/api/v6/rockdev/places/${id}/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=false`,
    {credentials:'same-origin',cache:'no-store'});if(!r.ok)throw Error('Saved photo media unavailable');return r.json();},outsidePlaceId);
   const saved=media.boulders.flatMap(v=>v.photos).find(v=>v.id===outsidePhotoId);assert.ok(saved,'Applied photo is missing from the existing media read contract');
   const integrity=await a.page.evaluate(async id=>{const auth=await fetch('/api/v1/rockdev/photos/'+id+'/read-authorization',{credentials:'same-origin',cache:'no-store'});
    if(!auth.ok)throw Error('Protected photo authorization unavailable');const capability=await auth.json();
    const image=await fetch(capability.url,{cache:'no-store'});if(!image.ok)throw Error('Protected original unavailable');
    const sha=await crypto.subtle.digest('SHA-256',await image.arrayBuffer());return {declaredSha:capability.sha256,receivedSha:[...new Uint8Array(sha)].map(b=>b.toString(16).padStart(2,'0')).join('')};},outsidePhotoId);
   assert.equal(integrity.declaredSha,expectedSha);assert.equal(integrity.receivedSha,expectedSha);
   await a.page.goto(`${origin}/?view=map&place=${outsidePlaceId}&tab=media`,{waitUntil:'domcontentloaded'});
   const photoImage=a.page.locator('.photo-card img.boulder-photo').first();await photoImage.waitFor({timeout:45000});
   await photoImage.evaluate(async e=>{await e.decode();if(e.naturalWidth!==1200)throw Error('Public protected photo pixels are missing');});
   return {photoBatchId,outsidePlaceId,outsidePhotoId,blobSha256:expectedSha,originalIdentityPreserved:true};
  });
 }
}catch(e){failure={name:e.name,message:String(e.message).slice(0,600)};process.exitCode=1;}
finally{await a?.context.close().catch(()=>{});await b?.context.close().catch(()=>{});await report();await proxy.close();
 console.log(JSON.stringify({failed:!!failure||errors.length>0,events:events.map(({name,passed})=>({name,passed})),failure,errors}));
 if(errors.length)process.exitCode=1;}

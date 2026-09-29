#!/usr/bin/env node
// Public-stack, real-session write journey. Evidence and credentials stay in private directories.
import {createHmac,createHash} from 'node:crypto';
import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {mkdir,open,readFile,rm,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';
import sharp from 'sharp';
import {promisify} from 'node:util';
import {createCandidateUiProxy} from './live-candidate-ui-proxy.mjs';

const origin='https://rockdev.topomare.de';
const args=process.argv.slice(2),options={};
if(args.length%2)throw Error('Every option requires a value');
for(let i=0;i<args.length;i+=2){const key=args[i]?.replace(/^--/u,'');
  if(!['browser','credentials','output','photo','role','candidate-ui','geotagged-photo','resume-place','resume-problem','verify-only','reopen-only','archive-only','restore-only','replace-only','replacement-photo'].includes(key)||options[key])throw Error('Unknown or duplicate option');
  options[key]=args[i+1];}
if(!['chromium','firefox'].includes(options.browser)||!['contributor_a','contributor_b'].includes(options.role)||
  !['credentials','output','photo'].every(key=>options[key]?.startsWith('/')&&resolve(options[key])===options[key]))
  throw Error('Usage: live-place-media-e2e.mjs --browser chromium|firefox --credentials PRIVATE_DIR --output NEW_PRIVATE_DIR --photo JPEG --role contributor_a|contributor_b');
if(options['verify-only']&&options['verify-only']!=='true')throw Error('verify-only must be true');
if(options['candidate-ui']&&(!options['candidate-ui'].startsWith('/')||resolve(options['candidate-ui'])!==options['candidate-ui']))throw Error('Candidate UI requires an absolute path');
if(options['geotagged-photo']&&options['geotagged-photo']!=='true')throw Error('geotagged-photo must be true');
if(options['verify-only']&&(!options['resume-place']||!options['resume-problem']))throw Error('Verification requires saved place and problem IDs');
if(options['reopen-only']&&options['reopen-only']!=='true')throw Error('reopen-only must be true');
if(options['reopen-only']&&(!options['resume-place']||!options['resume-problem']||options['verify-only']))
  throw Error('Reopen requires saved place and problem IDs');
for(const mode of ['archive-only','restore-only'])if(options[mode]&&options[mode]!=='true')throw Error(`${mode} must be true`);
if(options['archive-only']&&options['restore-only'])throw Error('Choose one lifecycle mode');
if((options['archive-only']||options['restore-only'])&&(!options['resume-place']||!options['resume-problem']))
  throw Error('Lifecycle verification requires saved place and problem IDs');
if(options['replace-only']&&options['replace-only']!=='true')throw Error('replace-only must be true');
if(options['replace-only']&&(!options['resume-place']||!options['resume-problem']||
  !options['replacement-photo']?.startsWith('/')||resolve(options['replacement-photo'])!==options['replacement-photo']))
  throw Error('Replacement requires saved IDs and a private replacement photo');
process.umask(0o077);
if(await stat(options.output).then(()=>true,()=>false))throw Error('Evidence directory must be new');
await mkdir(options.output,{mode:0o700});
const handle=await open(join(options.credentials,`${options.role}.json`),constants.O_RDONLY|constants.O_NOFOLLOW);
let credential;
try{const s=await handle.stat();if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.geteuid()||s.size>4096)throw Error('Credentials are not private');
  credential=JSON.parse(await handle.readFile('utf8'));
}finally{await handle.close();}
if(credential.issuer!=='https://auth.topomare.de/realms/topomare')throw Error('Unexpected issuer');
function totp(seed){const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,acc=0;
  for(const c of seed.replace(/=+$/u,'').toUpperCase()){const n=abc.indexOf(c);if(n<0)throw Error('Invalid TOTP seed');acc=(acc<<5)|n;bits+=5;
    if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}}
  const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',Buffer.from(bytes)).update(count).digest(),offset=digest.at(-1)&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');}
function sanitize(url){try{const u=new URL(url,origin);return u.origin+u.pathname;}catch{return 'invalid-url';}}
const profile=join(options.output,'.profile');
const proxy=options['candidate-ui']?await createCandidateUiProxy({root:options['candidate-ui'],privateDir:options.output}):undefined;
await mkdir(profile,{mode:0o700});
if(options.browser==='firefox'&&proxy){
  const run=promisify(execFile);await run('certutil',['-N','--empty-password','-d','sql:'+profile]);
  await run('certutil',['-A','-d','sql:'+profile,'-n','Rockdev candidate static CA','-t','C,,','-i',proxy.certificate]);
}
const type=options.browser==='chromium'?chromium:firefox;
const context=await type.launchPersistentContext(profile,{headless:true,acceptDownloads:false,
  ...(proxy?{proxy:{server:proxy.server}}:{}),
  ...(options.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage',...(proxy?['--ignore-certificate-errors']:[])],...(proxy?{ignoreHTTPSErrors:true}:{})}:{}),
  permissions:['geolocation'],viewport:{width:1440,height:900}});
const page=context.pages()[0]??await context.newPage();
const events=[],requests=[],browserErrors=[],consoleDiagnostics=[],fixtures=[];
let authenticated=false,stage='login';
const starts=new WeakMap();
page.on('pageerror',error=>{if(authenticated)browserErrors.push({kind:'pageerror',name:error.name});});
page.on('console',message=>{if(authenticated&&message.type()==='error')consoleDiagnostics.push({kind:'console',
  message:message.text().replace(/https?:\/\/\S+/gu,value=>sanitize(value)).slice(0,180)});});
page.on('request',request=>{if(authenticated&&request.url().startsWith(origin))starts.set(request,performance.now());});
page.on('requestfinished',async request=>{const begin=starts.get(request);if(begin===undefined)return;
  const response=await request.response().catch(()=>null),status=response?.status()??null;
  const errorCode=status===409&&request.url().includes('/editor-launches')?
    await response.json().then(body=>body?.error??null,()=>null):null;
  requests.push({method:request.method(),url:sanitize(request.url()),status,
    durationMs:Math.round(performance.now()-begin),...(errorCode?{errorCode}:{})});});
page.on('requestfailed',request=>{if(authenticated&&!/(?:ERR_ABORTED|NS_BINDING_ABORTED)/u.test(request.failure()?.errorText??''))
  browserErrors.push({kind:'requestfailed',url:sanitize(request.url())});});
async function step(name,action){stage=name;const begin=performance.now();let detail,passed=false;
  try{detail=await action();passed=true;return detail;}finally{const screenshot=`${String(events.length+1).padStart(3,'0')}-${name}.png`;
    await page.screenshot({path:join(options.output,screenshot),fullPage:false}).catch(()=>undefined);
    events.push({name,passed,durationMs:Math.round(performance.now()-begin),url:sanitize(page.url()),screenshot,
      ...(detail===undefined?{}:{detail})});}}
try{
  await page.goto(origin,{waitUntil:'domcontentloaded',timeout:30000});
  await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click({timeout:30000});
  await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);
  await page.locator('#kc-login').click();await page.locator('#topomare-mfa-select-form').waitFor({timeout:30000});
  await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
  await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
  await page.waitForURL(url=>url.origin===origin,{timeout:45000});
  await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});authenticated=true;
  const name=`Rockdev E2E ${options.role} ${new Date().toISOString().slice(0,10)} ${crypto.randomUUID().slice(0,8)} Boulder`;
  let created;
  if(options['resume-place']){
    created=await step('reopen-existing-boulder',async()=>{
      const placeId=options['resume-place'];
      if(!/^[0-9a-f-]{36}$/u.test(placeId))throw Error('Invalid resume place');
      await page.goto(`${origin}/?view=map&place=${placeId}&tab=media`,{waitUntil:'domcontentloaded'});
      await page.getByRole('tab',{name:'Photos & Topos'}).waitFor({timeout:30000});
      fixtures.push({type:'BOULDER',id:placeId});
      return {placeId};
    });
  }else created=await step('create-boulder-with-photo',async()=>{
    await page.getByRole('button',{name:'Propose',exact:true}).click();
    if(options['geotagged-photo']){
      const picker=page.waitForEvent('filechooser');
      await page.getByRole('menuitem',{name:'From geotagged photo',exact:true}).click();
      await (await picker).setFiles(options.photo);
      await page.getByText('Photo GPS records the camera location.',{exact:false}).waitFor();
      if(Number(await page.getByLabel('Longitude',{exact:true}).inputValue())!==-9.087||
        Number(await page.getByLabel('Latitude',{exact:true}).inputValue())!==38.443)throw Error('Photo GPS did not match the labeled test image');
    }else await page.getByRole('menuitem',{name:'From coordinates',exact:true}).click();
    await page.getByRole('heading',{name:'Add boulder'}).waitFor();
    await page.getByLabel('Location name').fill(name);
    if(!options['geotagged-photo']){await page.getByLabel('Longitude').fill('-9.087');await page.getByLabel('Latitude').fill('38.443');}
    await page.getByLabel('Working notes').fill('ROCKDEV E2E TEST RECORD. Machine operated public live journey.');
    if(!options['geotagged-photo'])await page.getByLabel('Choose boulder photos').setInputFiles(options.photo);
    const responsePromise=page.waitForResponse(response=>response.url().includes('/v4/rockdev/places/point-proposals')&&response.request().method()==='POST',{timeout:30000});
    await page.getByRole('button',{name:'Create',exact:true}).click();
    const response=await responsePromise,body=await response.json().catch(()=>null);
    if(response.status()!==201&&response.status()!==200)throw Error(`Create returned ${response.status()}`);
    if(options['geotagged-photo']&&body?.place?.positionSource!=='GPS')throw Error('Saved photo proposal lost its GPS attribution');
    await page.getByText('Boulder saved',{exact:true}).waitFor({timeout:30000});
    await page.waitForFunction(()=>new URL(location.href).searchParams.has('place'),{timeout:10000});
    const placeId=body?.place?.placeId??new URL(page.url()).searchParams.get('place');
    if(!/^[0-9a-f-]{36}$/u.test(placeId??''))throw Error('Saved place did not include an ID');
    fixtures.push({type:'BOULDER',id:placeId,name});
    return {placeId,name,responseStatus:response.status(),responseKeys:Object.keys(body??{})};
  });
  await step('photo-upload-and-preview',async()=>{
    if(options['resume-place']&&!options['resume-problem']){
      const saved=await page.evaluate(async id=>{
        const response=await fetch(`/api/v6/rockdev/places/${id}/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=false`,{credentials:'same-origin',cache:'no-store'});
        if(!response.ok)return null;const body=await response.json();return body.boulders?.flatMap(b=>b.photos??[]).length;
      },created.placeId);
      if(saved===0)await page.getByLabel('Choose boulder photos',{exact:true}).setInputFiles(options.photo);
    }
    await page.locator('.photo-card img.boulder-photo').first().waitFor({timeout:60000});
    const image=page.locator('.photo-card img.boulder-photo').first();
    await image.evaluate(async element=>{if(!element.complete)await new Promise((resolve,reject)=>{element.addEventListener('load',resolve,{once:true});element.addEventListener('error',reject,{once:true});});
      if(element.naturalWidth<1)throw Error('Protected preview has no pixels');});
    return {previewVisible:await image.isVisible(),naturalWidth:await image.evaluate(e=>e.naturalWidth)};
  });
  if(options['geotagged-photo'])await step('protected-original-integrity',async()=>{
    const expected=createHash('sha256').update(await readFile(options.photo)).digest('hex');
    const value=await page.evaluate(async placeId=>{
      const response=await fetch(`/api/v6/rockdev/places/${placeId}/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=false`,{credentials:'same-origin',cache:'no-store'});
      if(!response.ok)throw Error('Media inspection failed');const body=await response.json();
      const photo=body.boulders?.flatMap(b=>b.photos??[])[0];if(!photo)throw Error('No protected photo');
      const authorization=await fetch(`/api/v1/rockdev/photos/${photo.id}/read-authorization`,{credentials:'same-origin',cache:'no-store'});
      if(!authorization.ok)throw Error('Original photo authorization failed');const grant=await authorization.json();
      const original=await fetch(grant.url,{cache:'no-store'});if(!original.ok)throw Error('Protected original read failed');
      const bytes=await original.arrayBuffer();if(bytes.byteLength>64*1024**2)throw Error('Oversized test original');
      const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',bytes)),b=>b.toString(16).padStart(2,'0')).join('');
      return {sha256:grant.sha256,downloadedSha256:digest};
    },created.placeId);
    if(value?.sha256!==expected||value?.downloadedSha256!==expected)throw Error('Protected original photo digest changed');
    return {originalDigestVerified:true};
  });
  await step('refresh-persisted-media',async()=>{
    await page.goto(`${origin}/?view=map&place=${created.placeId}&tab=media`,{waitUntil:'domcontentloaded'});
    await page.getByRole('tab',{name:'Photos & Topos'}).waitFor({timeout:30000});
    const image=page.locator('.photo-card img.boulder-photo').first();
    await image.waitFor({timeout:30000});
    await image.evaluate(async element=>{if(!element.complete)await new Promise((resolve,reject)=>{element.addEventListener('load',resolve,{once:true});element.addEventListener('error',reject,{once:true});});
      if(element.naturalWidth<1)throw Error('Persisted preview has no pixels');});
    return {placeId:created.placeId,previewVisible:await image.isVisible(),naturalWidth:await image.evaluate(e=>e.naturalWidth)};
  });
  if(options['replace-only'])await step('replace-photo-and-redraw',async()=>{
    const before=await page.evaluate(async placeId=>{
      const response=await fetch(`/api/v6/rockdev/places/${placeId}/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=false`,
        {credentials:'same-origin',cache:'no-store'});
      const data=await response.json();return data.boulders?.flatMap(b=>b.photos??[])[0]?.id??null;
    },created.placeId);
    if(!before)throw Error('Source protected photo is unavailable');
    await page.getByRole('button',{name:'Replace photo'}).first().click();
    const dialog=page.getByRole('dialog',{name:'Replace photo'});
    const started=page.waitForResponse(response=>response.request().method()==='POST'&&
      new URL(response.url()).pathname.endsWith(`/v1/rockdev/photos/${before}/replacements`),{timeout:30000});
    await dialog.getByRole('button',{name:'Start replacement'}).click();
    const startResponse=await started,startBody=await startResponse.json();
    if(startResponse.status()!==201||!/^[0-9a-f-]{36}$/u.test(startBody.replacementId??''))
      throw Error(`Replacement start returned ${startResponse.status()}`);
    const replacementId=startBody.replacementId;
    if(startBody.state==='AWAITING_UPLOAD')
      await dialog.locator('#replacement-photo-file').setInputFiles(options['replacement-photo']);
    else if(startBody.state!=='REDRAWING')
      throw Error(`Replacement cannot resume from ${startBody.state}`);
    if(!startBody.candidateDrawingId){
      await dialog.getByRole('button',{name:'Prepare blank topo'}).waitFor({state:'visible',timeout:60000});
      await dialog.getByRole('button',{name:'Prepare blank topo'}).click();
    }
    await dialog.getByRole('button',{name:/Rockdev E2E route/u}).first().waitFor({state:'visible',timeout:60000});
    const draft=await page.evaluate(async id=>{
      const response=await fetch(`/api/v1/rockdev/photo-replacements/${id}`,{credentials:'same-origin',cache:'no-store'});
      return response.ok?await response.json():null;
    },replacementId);
    const candidateProblemId=draft?.problems?.find(p=>p.sourceProblemId===options['resume-problem'])?.candidateProblemId;
    if(!/^[0-9a-f-]{36}$/u.test(candidateProblemId??''))throw Error('Replacement has no carried problem');
    const popupPromise=page.waitForEvent('popup',{timeout:30000});
    await dialog.getByRole('button',{name:/Rockdev E2E route/u}).first().click();
    const editor=await popupPromise;
    editor.on('pageerror',error=>browserErrors.push({kind:'replacement-editor-pageerror',name:error.name}));
    editor.on('response',response=>{if(response.status()>=400)requests.push({method:response.request().method(),
      url:sanitize(response.url()),status:response.status(),durationMs:null});});
    await editor.waitForURL(url=>url.pathname.startsWith('/drawpile/'),{timeout:60000});
    await editor.getByText('Drawpile Web',{exact:true}).waitFor({state:'hidden',timeout:120000});
    await editor.getByText('Opening problem…',{exact:true}).waitFor({state:'hidden',timeout:90000});
    const editorText=await editor.locator('body').innerText();
    if(!editorText.includes('Problem layers')||editorText.includes('unavailable'))
      throw Error('Replacement editor did not connect to the scoped problem layer');
    await editor.screenshot({path:join(options.output,'replacement-editor-connected.png')});
    await editor.getByRole('button',{name:'Draw',exact:true}).click();
    await editor.mouse.move(330,730);await editor.mouse.down();
    await editor.mouse.move(550,580,{steps:25});await editor.mouse.move(820,350,{steps:30});await editor.mouse.up();
    await editor.screenshot({path:join(options.output,'replacement-editor-drawn.png')});
    const closed=editor.waitForEvent('close',{timeout:30000});
    await editor.getByRole('button',{name:'Done',exact:true}).click();await closed;
    await page.waitForTimeout(12000);
    const refreshed=page.waitForResponse(response=>response.request().method()==='GET'&&
      new URL(response.url()).pathname.endsWith(`/v1/rockdev/photo-replacements/${replacementId}`),{timeout:30000});
    await dialog.getByRole('button',{name:'Refresh status'}).click();
    await refreshed;
    await dialog.getByRole('button',{name:'Refresh status'}).click({trial:true});
    const confirmation=page.waitForResponse(response=>response.request().method()==='POST'&&
      new URL(response.url()).pathname.endsWith(`/v1/rockdev/photo-replacements/${replacementId}/confirm`),{timeout:30000});
    await dialog.getByRole('button',{name:'Confirm replacement'}).click();
    const confirmResponse=await confirmation,confirmed=await confirmResponse.json().catch(()=>null);
    if(confirmResponse.status()!==200||confirmed?.state!=='COMPLETED')
      throw Error(`Replacement confirmation returned ${confirmResponse.status()} ${confirmed?.state??'unknown'}`);
    await page.goto(`${origin}/?view=map&place=${created.placeId}&tab=media`,{waitUntil:'domcontentloaded'});
    const after=await page.evaluate(async({placeId,problemId})=>{
      const response=await fetch(`/api/v6/rockdev/places/${placeId}/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=false`,
        {credentials:'same-origin',cache:'no-store'});
      const data=await response.json(),photo=data.boulders?.flatMap(b=>b.photos??[])[0];
      return {photoId:photo?.id,previewRevisionId:photo?.currentPreviewRevisionId,
        problem:photo?.drawing?.problems?.find(p=>p.id===problemId)};
    },{placeId:created.placeId,problemId:candidateProblemId});
    if(after.photoId!==draft.candidatePhotoId||!after.previewRevisionId||after.problem?.lineDrawn!==true)
      throw Error('Replacement photo and verified route did not persist');
    await page.locator('.photo-card img.boulder-photo').first().waitFor({timeout:30000});
    await page.locator('.photo-card img.boulder-photo').first().screenshot({path:join(options.output,'replacement-persisted-preview.png')});
    return {replacementId,sourcePhotoId:before,candidatePhotoId:after.photoId,
      sourceProblemId:options['resume-problem'],candidateProblemId,previewRevisionId:after.previewRevisionId,
      lineDrawn:true,confirmedState:confirmed.state};
  });
  if(options['archive-only']||options['restore-only'])await step(options['archive-only']?'archive-problem':'restore-problem',async()=>{
    const archive=Boolean(options['archive-only']),operation=archive?'archive':'restore';
    await page.goto(`${origin}/?view=${archive?'map':'browse'}&place=${created.placeId}&tab=media${archive?'':'&archive=ARCHIVED'}`,
      {waitUntil:'domcontentloaded'});
    await page.getByRole('tab',{name:'Photos & Topos'}).waitFor({timeout:30000});
    const target=await page.evaluate(async({placeId,problemId,includeArchived})=>{
      const response=await fetch(`/api/v6/rockdev/places/${placeId}/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=${includeArchived}`,
        {credentials:'same-origin',cache:'no-store'});
      if(!response.ok)return null;
      const body=await response.json(),photos=body.boulders?.flatMap(boulder=>boulder.photos??[])??[];
      for(const [photoIndex,photo] of photos.entries()){
        const problems=(photo.drawing?.problems??[]).toSorted((a,b)=>a.stableCode.localeCompare(b.stableCode,undefined,{numeric:true}));
        const problemIndex=problems.findIndex(problem=>problem.id===problemId);
        if(problemIndex>=0)return {photoIndex,problemIndex,archiveState:problems[problemIndex].archiveState};
      }
      return null;
    },{placeId:created.placeId,problemId:options['resume-problem'],includeArchived:!archive});
    if(!target||target.archiveState!==(archive?'ACTIVE':'ARCHIVED'))
      throw Error('Exact lifecycle problem is unavailable');
    const action=page.locator('.photo-card').nth(target.photoIndex).locator('.topo-problem-details')
      .nth(target.problemIndex).getByRole('button',{name:archive?'Archive problem':'Restore problem'});
    await action.waitFor({state:'visible',timeout:30000});await action.click();
    const dialog=page.getByRole('dialog',{name:archive?'Archive problem':'Restore problem'});
    await dialog.getByRole('textbox',{name:'Reason'}).fill('ROCKDEV E2E TEST RECORD lifecycle verification.');
    const responsePromise=page.waitForResponse(response=>response.request().method()==='POST'&&
      new URL(response.url()).pathname.endsWith(`/v6/rockdev/topo-problems/${options['resume-problem']}/${operation}`),
      {timeout:30000});
    await dialog.locator('.ant-modal-footer').getByRole('button',{name:archive?'Archive':'Restore'}).click();
    const response=await responsePromise;
    if(response.status()!==200)throw Error(`${operation} returned ${response.status()}`);
    let line;
    for(let attempt=0;attempt<20;attempt++){
      line=await page.evaluate(async({placeId,problemId})=>{
        const response=await fetch(`/api/v6/rockdev/places/${placeId}/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=true`,
          {credentials:'same-origin',cache:'no-store'});
        if(!response.ok)return null;
        const data=await response.json();
        return data.boulders?.flatMap(b=>b.photos??[]).flatMap(p=>p.drawing?.problems??[]).find(p=>p.id===problemId)??null;
      },{placeId:created.placeId,problemId:options['resume-problem']});
      if(line?.archiveState===(archive?'ARCHIVED':'ACTIVE'))break;
      await page.waitForTimeout(1000);
    }
    if(line?.archiveState!==(archive?'ARCHIVED':'ACTIVE'))throw Error('Lifecycle state did not persist');
    await page.reload({waitUntil:'domcontentloaded'});
    return {operation,problemId:line.id,archiveState:line.archiveState,responseStatus:response.status()};
  });
  if(!options['verify-only']&&!options['archive-only']&&!options['restore-only']&&!options['replace-only'])await step('problem-and-editor-journey',async()=>{
    let dialog,problemId=options['resume-problem'];
    if(problemId&&!/^[0-9a-f-]{36}$/u.test(problemId))throw Error('Invalid resume problem');
    if(!options['resume-problem']){
      await page.getByRole('button',{name:'Add problem'}).first().click();
      dialog=page.getByRole('dialog',{name:'Add problem'});
      await dialog.getByLabel('Problem name (optional)').fill(`Rockdev E2E route ${created.placeId.slice(0,8)}`);
      await dialog.getByLabel('Grade (Font)').fill('4');
      await dialog.getByLabel('Start, top, and other constraints').fill('ROCKDEV E2E TEST ROUTE. Starts at marked lower left and finishes at upper right.');
    }
    const popupPromise=page.waitForEvent('popup',{timeout:30000});
    if(dialog){
      const problemResponse=page.waitForResponse(response=>response.request().method()==='POST'&&
        /\/v6\/rockdev\/(?:photos|drawings)\/[^/]+\/problems$/u.test(new URL(response.url()).pathname),{timeout:30000});
      await dialog.getByRole('button',{name:'Save and open topo editor'}).click();
      const response=await problemResponse,body=await response.json();
      problemId=body.problemId??body.problem?.id;
      if(!/^[0-9a-f-]{36}$/u.test(problemId??''))throw Error('Saved problem did not include its ID');
    }
    else {
      const target=await page.evaluate(async({placeId,problemId})=>{
        const response=await fetch(`/api/v6/rockdev/places/${placeId}/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=false`,
          {credentials:'same-origin',cache:'no-store'});
        if(!response.ok)return null;
        const data=await response.json(),photos=data.boulders?.flatMap(b=>b.photos??[])??[];
        for(let index=0;index<photos.length;index++){
          const problems=photos[index].drawing?.problems??[],problem=problems.find(p=>p.id===problemId);
          if(problem)return {photoIndex:index,name:problem.presentationName,
            activeCount:problems.filter(p=>p.archiveState==='ACTIVE').length};
        }
        return null;
      },{placeId:created.placeId,problemId});
      if(!target)throw Error('Requested native problem is unavailable');
      await page.locator('.photo-card').nth(target.photoIndex).getByRole('button',{name:'Open topo editor',exact:true}).click();
      if(target.activeCount>1)await page.getByRole('dialog',{name:'Choose a problem to edit',exact:true})
        .getByRole('button',{name:target.name,exact:true}).click();
    }
    fixtures.push({type:'PROBLEM',id:problemId});
    const editor=await popupPromise;
    const nativeInput={socketCount:0,sentFrames:0,receivedFrames:0,routeGestureFrames:0};
    editor.on('websocket',socket=>{
      nativeInput.socketCount++;
      socket.on('framereceived',()=>nativeInput.receivedFrames++);
      socket.on('framesent',({payload})=>{
        nativeInput.sentFrames++;
        if(Buffer.from(payload).includes(Buffer.from('topomare-route-gesture-v1')))nativeInput.routeGestureFrames++;
      });
    });
    editor.on('pageerror',error=>browserErrors.push({kind:'editor-pageerror',name:error.name}));
    editor.on('console',message=>{if(message.type()==='error')consoleDiagnostics.push({kind:'editor-console',
      message:message.text().replace(/https?:\/\/\S+/gu,value=>sanitize(value)).slice(0,180)});});
    editor.on('response',response=>{if(response.status()>=400)requests.push({method:response.request().method(),
      url:sanitize(response.url()),status:response.status(),durationMs:null});});
    await editor.waitForURL(url=>url.pathname.startsWith('/drawpile/'),{timeout:60000});
    await editor.waitForLoadState('domcontentloaded',{timeout:30000});
    await editor.screenshot({path:join(options.output,'editor-launch.png')}).catch(()=>undefined);
    await editor.getByText('Drawpile Web',{exact:true}).waitFor({state:'hidden',timeout:120000});
    await editor.screenshot({path:join(options.output,'editor-loaded.png')}).catch(()=>undefined);
    await editor.getByText('Opening problem…',{exact:true}).waitFor({state:'hidden',timeout:90000});
    await editor.screenshot({path:join(options.output,'editor-connected.png')}).catch(()=>undefined);
    const connected={editorOrigin:new URL(editor.url()).origin,editorPath:new URL(editor.url()).pathname,
      editorTitle:await editor.title(),editorText:(await editor.locator('body').innerText()).slice(0,500),
      canvases:await editor.locator('canvas').count()};
    connected.nativeInput=nativeInput;
    if(!connected.editorText.includes('Problem layers')||connected.editorText.includes('unavailable'))
      throw Error('Drawpile did not connect to the scoped problem layer');
    if(!options['reopen-only']){
      await editor.getByRole('button',{name:'Draw',exact:true}).click();
      // Verify a visible Native canvas change before Done can close the editor.
      // Exclude the toolbar, sidebar and cursor's final position.
      const region={x:250,y:500,width:390,height:280};
      const before=await sharp(await editor.screenshot({clip:region})).removeAlpha().raw().toBuffer();
      await editor.mouse.move(340,720);await editor.mouse.down();
      await editor.mouse.move(540,610,{steps:20});
      await editor.mouse.move(790,360,{steps:25});await editor.mouse.up();
      let changedPixels=0;
      for(let attempt=0;attempt<30;attempt++){
        const after=await sharp(await editor.screenshot({clip:region})).removeAlpha().raw().toBuffer();
        if(after.length!==before.length)throw Error('Native drawing surface changed size');
        changedPixels=0;
        for(let offset=0;offset<after.length;offset+=3){
          if(Math.abs(after[offset]-before[offset])+Math.abs(after[offset+1]-before[offset+1])+
            Math.abs(after[offset+2]-before[offset+2])>80)changedPixels++;
        }
        if(changedPixels>=250)break;
        await editor.waitForTimeout(500);
      }
      await editor.screenshot({path:join(options.output,'editor-drawn.png')});
      await writeFile(join(options.output,'native-input-evidence.json'),JSON.stringify(nativeInput)+'\n',{mode:0o600});
      if(changedPixels<250)throw Error('Native Draw did not produce visible route pixels');
      connected.drawnPixelChange=changedPixels;
    }
    const closed=editor.waitForEvent('close',{timeout:30000});
    await editor.getByRole('button',{name:'Done',exact:true}).click();
    await closed;
    return {...connected,problemId,drawn:!options['reopen-only'],doneClosedEditor:true};
  });
  if(!options['archive-only']&&!options['restore-only']&&!options['replace-only'])await step('persisted-drawing-after-done',async()=>{
    const problemId=options['resume-problem']??fixtures.find(fixture=>fixture.type==='PROBLEM')?.id;
    let value;
    for(let attempt=0;attempt<40;attempt++){
      value=await page.evaluate(async({placeId,problemId})=>{
      const response=await fetch(`/api/v6/rockdev/places/${placeId}/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=false`,
        {credentials:'same-origin',cache:'no-store'});
      if(!response.ok)return null;
      const data=await response.json();
      const photo=data.boulders?.flatMap(b=>b.photos??[])[0];
      const line=photo?.drawing?.problems?.find(p=>p.id===problemId);
      return line?.lineDrawn===true&&photo.currentPreviewRevisionId?
        {photoId:photo.id,previewRevisionId:photo.currentPreviewRevisionId,problemId:line.id,lineDrawn:true}:null;
      },{placeId:created.placeId,problemId});
      if(value)break;
      await page.waitForTimeout(3000);
    }
    if(!value)throw Error('Drawing revision and preview did not persist after Done');
    await page.goto(`${origin}/?view=map&place=${created.placeId}&tab=media`,{waitUntil:'domcontentloaded'});
    const image=page.locator('.photo-card img.boulder-photo').first();
    await image.waitFor({timeout:30000});
    await image.evaluate(async element=>{if(!element.complete)await new Promise((resolve,reject)=>{element.addEventListener('load',resolve,{once:true});element.addEventListener('error',reject,{once:true});});
      if(element.naturalWidth<1)throw Error('Drawn preview has no pixels');});
    let previewPixels;
    for(let attempt=0;attempt<3;attempt++){
      try{
        await image.waitFor({timeout:30000});await image.evaluate(e=>e.decode());
        await image.screenshot({path:join(options.output,'persisted-topo-preview.png')});
        previewPixels=await image.evaluate(e=>({width:e.naturalWidth,height:e.naturalHeight}));break;
      }catch(error){if(attempt===2||!String(error.message).includes('not attached'))throw error;}
    }
    try{
      const response=await context.request.get(await image.evaluate(e=>e.currentSrc),{timeout:15000});
      if(!response.ok()||!response.headers()['content-type']?.startsWith('image/png'))throw Error('Invalid preview');
      const rawPreview=await response.body();
      if(rawPreview.length>16*1024*1024)throw Error('Oversized preview');
      await writeFile(join(options.output,'persisted-topo-preview-original.png'),rawPreview,{mode:0o600});
      await response.dispose();
    }catch{throw Error('Could not retain the authorized original native PNG');}
    return {...value,previewPixels};
  });
}catch(error){events.push({name:'fatal',passed:false,stage,kind:error?.name??'Error',message:String(error?.message??error).slice(0,300),url:sanitize(page.url()),
  alerts:await page.locator('[role="alert"],.ant-alert-message').allTextContents().then(x=>x.map(s=>s.slice(0,150)),()=>[])});
  await page.screenshot({path:join(options.output,'fatal.png'),mask:[page.locator('#username,#password,#topomare-mfa-code,input[type="password"]')]}).catch(()=>undefined);
}finally{const expectedTransients=requests.filter(r=>r.method==='POST'&&r.status===409&&r.errorCode==='drawing_unavailable'&&
  r.url.includes('/editor-launches')&&requests.some(next=>next.method==='POST'&&next.url===r.url&&next.status===201));
  const report={variant:`${options.browser}-${options.role}`,authenticated,events,fixtures,requests,browserErrors,consoleDiagnostics,...(proxy?proxy.evidence():{}),
    expectedTransients,failed:events.some(e=>!e.passed)||browserErrors.length>0||
      requests.some(r=>r.url.startsWith(`${origin}/api/`)&&r.status>=400&&!expectedTransients.includes(r))};
  await writeFile(join(options.output,'trace.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  await context.close();await proxy?.close();await rm(profile,{recursive:true,force:true});
  console.log(JSON.stringify({authenticated,failed:report.failed,events:events.map(e=>({name:e.name,passed:e.passed})),fixtures}));
  if(report.failed)process.exitCode=1;}

#!/usr/bin/env node
// Finish a labeled live E2E Boulder through the public browser before its retained archive receipt.
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,rm,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';

const origin='https://rockdev.topomare.de';
const args=process.argv.slice(2),options={};
if(args.length%2)throw Error('Every option requires a value');
for(let i=0;i<args.length;i+=2){
  const key=args[i].replace(/^--/u,'');
  if(!['browser','credentials','output','place','name','role','verify-only','verify-archived','archive-problems'].includes(key)||options[key])throw Error('Unknown or duplicate option');
  options[key]=args[i+1];
}
if(!['chromium','firefox'].includes(options.browser)||!['contributor_a','contributor_b'].includes(options.role)||
  !['credentials','output'].every(key=>options[key]?.startsWith('/')&&resolve(options[key])===options[key])||
  !/^[0-9a-f-]{36}$/u.test(options.place??''))
  throw Error('Usage: live-e2e-fixture-stage.mjs --browser chromium|firefox --credentials PRIVATE_DIR --output NEW_PRIVATE_DIR --place UUID --role contributor_a|contributor_b');
if(options['verify-only']&&options['verify-only']!=='true')throw Error('verify-only must be true');
if(options['verify-archived']&&options['verify-archived']!=='true')throw Error('verify-archived must be true');
if(options['archive-problems']&&options['archive-problems']!=='true')throw Error('archive-problems must be true');
if(['archive-problems','verify-only','verify-archived'].filter(key=>options[key]).length>1)throw Error('Choose archive preparation or verification');
if(options.name&&!/^Rockdev E2E [\p{L}\p{N} ._:-]{1,180}$/u.test(options.name))throw Error('Exact labeled fixture name is required');
if(options['archive-problems']&&!options.name)throw Error('Problem archive preparation requires --name with the exact fixture label');
if(options['verify-archived']&&!options.name)throw Error('Archived verification requires the exact fixture label');
process.umask(0o077);
if(await stat(options.output).then(()=>true,()=>false))throw Error('Evidence directory must be new');
await mkdir(options.output,{mode:0o700});
const handle=await open(join(options.credentials,`${options.role}.json`),constants.O_RDONLY|constants.O_NOFOLLOW);
let credential;
try{const s=await handle.stat();if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.geteuid()||s.size>4096)
    throw Error('Browser credential file is not private');
  credential=JSON.parse(await handle.readFile('utf8'));
}finally{await handle.close();}
if(credential.issuer!=='https://auth.topomare.de/realms/topomare')throw Error('Unexpected issuer');
function totp(seed){
  const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,acc=0;
  for(const c of seed.replace(/=+$/u,'').toUpperCase()){
    const n=abc.indexOf(c);if(n<0)throw Error('Invalid TOTP seed');acc=(acc<<5)|n;bits+=5;
    if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}
  }
  const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',Buffer.from(bytes)).update(count).digest(),offset=digest.at(-1)&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');
}
const profile=join(options.output,'.profile');
const type=options.browser==='chromium'?chromium:firefox;
const context=await type.launchPersistentContext(profile,{headless:true,acceptDownloads:false,
  ...(options.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}:{}),
  viewport:{width:1440,height:900}});
const page=context.pages()[0]??await context.newPage();
const events=[],requests=[],errors=[];let authenticated=false,stage='login';
const starts=new WeakMap();
const clean=url=>{try{const u=new URL(url,origin);return u.origin+u.pathname;}catch{return 'invalid-url';}};
page.on('pageerror',error=>{if(authenticated)errors.push({kind:'pageerror',name:error.name});});
page.on('request',request=>{if(authenticated&&request.url().startsWith(origin))starts.set(request,performance.now());});
page.on('requestfinished',async request=>{const start=starts.get(request);if(start===undefined)return;
  requests.push({method:request.method(),url:clean(request.url()),
    status:await request.response().then(r=>r?.status()??null,()=>null),durationMs:Math.round(performance.now()-start)});});
page.on('requestfailed',request=>{if(authenticated&&!/(?:ERR_ABORTED|NS_BINDING_ABORTED)/u.test(request.failure()?.errorText??''))
  errors.push({kind:'requestfailed',url:clean(request.url())});});
async function step(name,action){stage=name;const started=performance.now();let detail,passed=false;
  try{detail=await action();passed=true;return detail;}finally{
    const screenshot=`${String(events.length+1).padStart(3,'0')}-${name}.png`;
    const screenshotError=await page.screenshot({path:join(options.output,screenshot),timeout:15000,animations:'disabled'})
      .then(()=>null,error=>String(error?.message??error).slice(0,160));
    events.push({name,passed:passed&&!screenshotError,durationMs:Math.round(performance.now()-started),screenshot,
      url:clean(page.url()),detail,...(screenshotError?{screenshotError}:{})});
  }}
try{
  await page.goto(origin,{waitUntil:'domcontentloaded',timeout:30000});
  await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();
  await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);
  await page.locator('#kc-login').click();await page.locator('#topomare-mfa-select-form').waitFor({timeout:30000});
  await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
  // Sequential fixture checks may authenticate the same actor within one
  // TOTP interval. Use a fresh interval to avoid replaying the earlier code
  // or submitting one just as it expires.
  await new Promise(resolve=>setTimeout(resolve,30000-(Date.now()%30000)+250));
  await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
  await page.waitForURL(url=>url.origin===origin,{timeout:45000});
  await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});authenticated=true;
  if(options['verify-archived']){
    await step('archived-fixture-readback',async()=>{
      const place=await page.evaluate(async id=>{const r=await fetch('/api/v5/rockdev/places/'+id,{credentials:'same-origin',cache:'no-store'});return r.ok?(await r.json()).place:null;},options.place);
      // The existing detail contract keeps the standalone stage; Browse carries
      // the separate archive state. Verify each through its owning read contract.
      if(place?.placeId!==options.place||place.name!==options.name||place.kind!=='BOULDER'||place.lifecycle!=='BUSTED'||place.parentPlaceId!==null)
        throw Error('Archived fixture identity or standalone stage did not persist');
      return {placeId:place.placeId,name:place.name,lifecycle:place.lifecycle,aggregateRevision:place.aggregateRevision};
    });
    await step('archived-browse-row',async()=>{
      await page.getByRole('tab',{name:'Browse',exact:true}).click();
      const browse=page.getByRole('main',{name:'Browse places, photos, problems and candidates'});
      await browse.waitFor();
      await browse.getByRole('combobox',{name:'Browse archive'}).locator('xpath=ancestor::*[contains(@class,"ant-select-selector")]').click();
      await page.locator('.ant-select-dropdown:visible .ant-select-item-option').filter({hasText:/^Archived$/u}).click();
      const name=browse.getByRole('button',{name:options.name,exact:true});
      await name.waitFor({timeout:30000});
      const row=name.locator('..');
      await row.getByText('Archived',{exact:true}).waitFor();
      await row.getByRole('button',{name:'Media and editing',exact:true}).click();
      return {exactArchivedRowVisible:true};
    });
    await step('archived-protected-media',async()=>{
      await page.getByRole('tab',{name:'Photos & Topos',exact:true}).waitFor({timeout:30000});
      const value=await page.evaluate(async id=>{
        const r=await fetch('/api/v6/rockdev/places/'+id+'/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=true',{credentials:'same-origin',cache:'no-store'});
        if(!r.ok)return null;const body=await r.json();
        if(body.boulders.some(b=>b.id!==id))return null;
        const photos=body.boulders.flatMap(b=>b.photos??[]);
        return {photos:photos.map(p=>({photoId:p.id,revisionId:p.currentPreviewRevisionId??null})),
          archivedProblems:photos.flatMap(p=>p.drawing?.problems??[]).filter(p=>p.archiveState==='ARCHIVED').length,
          activeProblems:photos.flatMap(p=>p.drawing?.problems??[]).filter(p=>p.archiveState==='ACTIVE').length};
      },options.place);
      if(value?.photos.length!==1||value.activeProblems!==0)throw Error('Archived protected media was not retained');
      const preview=page.locator('.photo-card img.boulder-photo').first();await preview.waitFor({timeout:30000});
      await preview.evaluate(async e=>{await e.decode();if(!e.naturalWidth||!e.naturalHeight)throw Error('Protected preview has no pixels');});
      return {...value,protectedPreviewDecoded:true};
    });
  }else{
  await step('open-e2e-boulder',async()=>{
    await page.goto(`${origin}/?view=map&place=${options.place}&tab=overview`,{waitUntil:'domcontentloaded'});
    await page.getByRole('tab',{name:'Overview'}).waitFor({timeout:30000});
    await page.getByRole('button',{name:'Change stage'}).waitFor({timeout:30000});
    const value=await page.evaluate(async id=>{const r=await fetch('/api/v5/rockdev/places/'+id,{credentials:'same-origin',cache:'no-store'});return r.ok?(await r.json()).place:null;},options.place);
    if(value?.placeId!==options.place||value.kind!=='BOULDER'||!/^Rockdev E2E /u.test(value.name)||
      (options.name&&value.name!==options.name))
      throw Error('Exact labeled E2E Boulder identity is required');
    return {placeId:options.place,initialParentPlaceId:value.parentPlaceId};
  });
  if(options['archive-problems'])await step('archive-cohort-problems',async()=>{
    const archived=[];
    for(let attempt=0;attempt<50;attempt++){
      const mediaResponse=page.waitForResponse(r=>r.request().method()==='GET'&&
        new URL(r.url()).pathname===`/api/v6/rockdev/places/${options.place}/media`,{timeout:30000});
      await page.goto(`${origin}/?view=map&place=${options.place}&tab=media`,{waitUntil:'domcontentloaded'});
      if(!(await mediaResponse).ok())throw Error('Fixture media did not load in the public app');
      await page.getByRole('tab',{name:'Photos & Topos'}).waitFor({timeout:30000});
      const target=await page.evaluate(async id=>{
        const r=await fetch('/api/v6/rockdev/places/'+id+'/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=false',{credentials:'same-origin',cache:'no-store'});
        if(!r.ok)return {error:'media-unavailable'};const body=await r.json();
        if(body.boulders.some(b=>b.id!==id))return {error:'unexpected-boulder'};
        const photos=body.boulders.flatMap(b=>b.photos??[]);
        for(const [photoIndex,photo] of photos.entries()){
          const problems=(photo.drawing?.problems??[]).toSorted((a,b)=>a.stableCode.localeCompare(b.stableCode,undefined,{numeric:true}));
          const problemIndex=problems.findIndex(p=>p.archiveState==='ACTIVE');
          if(problemIndex>=0)return {photoIndex,problemIndex,problemId:problems[problemIndex].id};
        }
        return {complete:true};
      },options.place);
      if(target.error)throw Error('Exact fixture media could not be inspected');
      if(target.complete)return {archivedProblems:archived,activeProblems:0};
      const action=page.locator('.photo-card').nth(target.photoIndex).locator('.topo-problem-details').nth(target.problemIndex).getByRole('button',{name:'Archive problem',exact:true});
      await action.waitFor({timeout:30000});await action.click();
      const dialog=page.getByRole('dialog',{name:'Archive problem',exact:true});
      await dialog.locator('textarea').fill('ROCKDEV E2E TEST RECORD. Field cohort qualification completed; retain media and drawing evidence.');
      const responsePromise=page.waitForResponse(r=>r.request().method()==='POST'&&new URL(r.url()).pathname===`/api/v6/rockdev/topo-problems/${target.problemId}/archive`,{timeout:30000});
      await dialog.locator('.ant-modal-footer').getByRole('button',{name:'Archive',exact:true}).click();
      const response=await responsePromise;if(response.status()!==200)throw Error('Fixture problem archive was rejected ('+response.status()+')');
      const receipt=await response.json();if(receipt.targetId!==target.problemId||receipt.archiveState!=='ARCHIVED')throw Error('Unexpected fixture archive receipt');
      archived.push({problemId:target.problemId,lifecycleRevision:receipt.lifecycleRevision});
    }
    throw Error('Fixture problem count exceeds its bounded cleanup limit');
  });
  if(!options['verify-only'])await step('transition-to-busted',async()=>{
    await page.goto(`${origin}/?view=map&place=${options.place}&tab=overview`,{waitUntil:'domcontentloaded'});
    await page.getByRole('tab',{name:'Overview'}).waitFor({timeout:30000});
    await page.getByRole('button',{name:'Change stage'}).click();
    const dialog=page.getByRole('dialog',{name:/^Change stage/u});
    await dialog.getByText('New stage',{exact:true}).waitFor({timeout:15000});
    await dialog.locator('.ant-select-selector').click();
    await page.locator('.ant-select-dropdown:visible .ant-select-item-option')
      .filter({hasText:'Busted'}).click();
    const pending=page.waitForResponse(response=>response.request().method()==='POST'&&
      new URL(response.url()).pathname.endsWith(`/v4/rockdev/places/${options.place}/transitions`),{timeout:30000});
    await dialog.getByRole('button',{name:'Apply transition'}).click();
    const response=await pending;
    if(![200,201,202].includes(response.status()))throw Error(`Transition returned ${response.status()}`);
    return {status:response.status()};
  });
  await step('busted-stage-persists',async()=>{
    let detail;
    for(let attempt=0;attempt<30;attempt++){
      detail=await page.evaluate(async place=>{const r=await fetch(`/api/v5/rockdev/places/${place}`,{credentials:'same-origin',cache:'no-store'});
        return {status:r.status,body:await r.json().catch(()=>null)};},options.place);
      if(detail.status===200&&detail.body?.place?.lifecycle==='BUSTED'&&detail.body.place.parentPlaceId===null)break;
      await page.waitForTimeout(1000);
    }
    if(detail?.status!==200||detail.body?.place?.lifecycle!=='BUSTED'||detail.body.place.parentPlaceId!==null)
      throw Error('Busted stage and standalone placement did not persist');
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('.ant-tag:visible').filter({hasText:/^Busted$/u}).first().waitFor({timeout:30000});
    return {placeId:options.place,name:detail.body.place.name,aggregateRevision:detail.body.place.aggregateRevision,
      lifecycle:detail.body.place.lifecycle,parentPlaceId:detail.body.place.parentPlaceId};
  });
  }
}catch(error){events.push({name:'fatal',passed:false,stage,kind:error?.name??'Error',
  message:String(error?.message??error).slice(0,500),url:clean(page.url()),
  options:await page.locator('[role="option"]').evaluateAll(items=>items.map(item=>({text:item.textContent?.trim().slice(0,60),
    disabled:item.getAttribute('aria-disabled'),visible:!!(item.offsetWidth||item.offsetHeight||item.getClientRects().length)}))).catch(()=>[])});
  await page.screenshot({path:join(options.output,'fatal.png'),timeout:15000,animations:'disabled',
    ...(authenticated?{}:{mask:page.locator('#username,#password,#topomare-mfa-code,input[type="password"]')})}).catch(()=>undefined);
}finally{const report={browser:options.browser,role:options.role,authenticated,placeId:options.place,events,requests,errors,
  failed:events.some(e=>!e.passed)||errors.length>0||requests.some(r=>r.url.startsWith(`${origin}/api/`)&&r.status>=400)};
  await writeFile(join(options.output,'trace.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  await context.close();await rm(profile,{recursive:true,force:true});
  console.log(JSON.stringify({authenticated,failed:report.failed,events:events.map(e=>({name:e.name,passed:e.passed,detail:e.detail}))}));
  if(report.failed)process.exitCode=1;}

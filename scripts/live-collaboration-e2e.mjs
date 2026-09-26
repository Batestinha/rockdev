#!/usr/bin/env node
// Real public Platform sessions and a labeled Rockdev test record. Evidence stays private.
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,rm,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';

const origin='https://rockdev.topomare.de',issuer='https://auth.topomare.de/realms/topomare';
const argv=process.argv.slice(2),args={};
if(argv.length%2)throw Error('Each option requires a value');
for(let i=0;i<argv.length;i+=2){const key=argv[i].replace(/^--/u,'');
  if(!['browser','credentials','output','place','problem'].includes(key)||args[key])throw Error('Unknown or duplicate option');
  args[key]=argv[i+1];}
if(!['chromium','firefox'].includes(args.browser)||!['credentials','output'].every(key=>
  args[key]?.startsWith('/')&&resolve(args[key])===args[key])||
  !['place','problem'].every(key=>/^[0-9a-f-]{36}$/u.test(args[key]??'')))
  throw Error('Usage: live-collaboration-e2e.mjs --browser chromium|firefox --credentials PRIVATE_DIR --output NEW_PRIVATE_DIR --place UUID --problem UUID');
process.umask(0o077);
if(await stat(args.output).then(()=>true,()=>false))throw Error('Evidence directory must be new');
await mkdir(args.output,{mode:0o700});
function base32(seed){let bits=0,acc=0;const bytes=[];for(const c of seed.replace(/=+$/u,'').toUpperCase()){
  const n='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c);if(n<0)throw Error('Invalid TOTP seed');
  acc=(acc<<5)|n;bits+=5;if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}}
  return Buffer.from(bytes);}
function totp(seed){const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',base32(seed)).update(count).digest(),offset=digest.at(-1)&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');}
async function credential(role){const file=await open(join(args.credentials,`${role}.json`),constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const s=await file.stat();if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.geteuid())throw Error('Credential is not private');
    const value=JSON.parse(await file.readFile('utf8'));if(value.issuer!==issuer)throw Error('Unexpected issuer');return value;
  }finally{await file.close();}}
function clean(url){try{const value=new URL(url,origin);return value.origin+value.pathname;}catch{return 'invalid-url';}}
const browserType=args.browser==='firefox'?firefox:chromium;
const sharedName=`Rockdev E2E shared boulder ${args.place.slice(0,8)} ${crypto.randomUUID().slice(0,6)}`;
const sharedDescription=`ROCKDEV E2E TEST ROUTE. Shared edit by contributor_b on ${args.place.slice(0,8)} ${crypto.randomUUID().slice(0,6)}.`;
const sessions=[],events=[],requests=[],errors=[],expectedInterruptions=[],offlineRoles=new Set(),offlineRequests=new WeakSet();
async function session(role){const profile=join(args.output,`.profile-${role}`);
  const context=await browserType.launchPersistentContext(profile,{headless:true,
    ...(args.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}:{}),
    viewport:{width:1440,height:900}}),page=context.pages()[0]??await context.newPage();
  sessions.push({context,profile});let authenticated=false;const starts=new WeakMap();
  page.on('pageerror',error=>{if(authenticated)errors.push({role,kind:'pageerror',name:error.name});});
  page.on('request',request=>{if(authenticated&&request.url().startsWith(origin))starts.set(request,performance.now());
    if(offlineRoles.has(role))offlineRequests.add(request);});
  page.on('requestfinished',async request=>{const start=starts.get(request);if(start!==undefined)
    requests.push({role,url:clean(request.url()),method:request.method(),status:await request.response().then(r=>r?.status()??null,()=>null),durationMs:Math.round(performance.now()-start)});});
  page.on('requestfailed',request=>{if(authenticated){const url=clean(request.url());
    if(offlineRoles.has(role)||offlineRequests.has(request)){
      expectedInterruptions.push({role,url,kind:'requestfailed'});return;}
    if(!/(?:ERR_ABORTED|NS_BINDING_ABORTED)/u.test(request.failure()?.errorText??''))errors.push({role,kind:'requestfailed',url});}});
  const c=await credential(role);await page.goto(origin,{waitUntil:'domcontentloaded',timeout:30000});
  await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();
  await page.locator('#username').fill(c.username);await page.locator('#password').fill(c.password);
  await page.locator('#kc-login').click();await page.locator('#topomare-mfa-select-form').waitFor({timeout:30000});
  await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
  await page.locator('#topomare-mfa-code').fill(totp(c.totpSeed));await page.locator('#topomare-mfa-verify').click();
  await page.waitForURL(url=>url.origin===origin,{timeout:45000});
  await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});authenticated=true;
  return page;}
async function step(page,name,fn){const started=performance.now();let detail,passed=false;
  try{detail=await fn();passed=true;return detail;}finally{const file=`${String(events.length+1).padStart(3,'0')}-${name}.png`;
    const screenshotError=await page.screenshot({path:join(args.output,file),timeout:15000,animations:'disabled'})
      .then(()=>null,error=>String(error?.message??error).slice(0,180));
    events.push({name,passed,durationMs:Math.round(performance.now()-started),url:clean(page.url()),screenshot:file,
      ...(screenshotError?{screenshotError}:{}),detail});}}
async function openPlace(page,tab='overview'){await page.goto(`${origin}/?view=map&place=${args.place}&tab=${tab}`,{waitUntil:'domcontentloaded'});
  const selected=page.getByRole('tab',{name:tab==='media'?'Photos & Topos':'Overview'});
  try{await selected.waitFor({timeout:12000});}
  catch(error){
    const retry=page.getByRole('button',{name:'Retry connection'});
    if(!await retry.isVisible())throw error;
    await retry.click();await selected.waitFor({timeout:30000});
  }}
async function read(page,kind,id,key){return page.evaluate(async({kind,id,key})=>{
  const response=await fetch(`/api/v11/rockdev/collaboration/${kind}/${id}/${key}`,{credentials:'same-origin',cache:'no-store'});
  return {status:response.status,body:await response.json().catch(()=>null)};},{kind,id,key});}
try{const a=await session('contributor_a'),b=await session('contributor_b');
  await step(b,'contributor-b-rename',async()=>{await openPlace(b);
    await b.getByRole('button',{name:'Rename',exact:true}).click();
    const dialog=b.getByRole('dialog',{name:'Rename boulder'}),input=dialog.getByRole('textbox',{name:'Place name'});
    await input.waitFor({state:'visible'});
    await input.click();
    await dialog.getByText('Editing',{exact:true}).waitFor({timeout:15000});
    const name=sharedName;
    await input.fill(name);
    await dialog.getByText('Saved · Mergin projection pending').waitFor({timeout:20000});
    const field=await read(b,'PLACE',args.place,'NAME');
    if(field.status!==200||field.body?.value!==name)throw Error('Shared place name did not persist');
    await dialog.getByRole('button',{name:'Close'}).last().click();
    return {name,fieldRevision:field.body.fieldRevision,projection:field.body.projection};});
  await step(a,'contributor-a-sees-rename',async()=>{await openPlace(a);
    const name=sharedName;
    await a.getByText(name,{exact:true}).first().waitFor({timeout:30000});
    const field=await read(a,'PLACE',args.place,'NAME');
    if(field.body?.value!==name)throw Error('Other contributor did not see saved name');
    return {name,projection:field.body.projection};});
  await step(b,'contributor-b-edits-problem',async()=>{await openPlace(b,'media');
    await b.getByRole('button',{name:'Edit problem'}).first().click();
    const dialog=b.getByRole('dialog',{name:'Edit problem'});
    const description=sharedDescription;
    await dialog.getByLabel('Description',{exact:true}).focus();
    await dialog.getByText('Editing',{exact:true}).waitFor({timeout:15000});
    await dialog.getByLabel('Description',{exact:true}).fill(description);
    await dialog.getByText('Saved · Mergin projection pending').first().waitFor({timeout:20000});
    const field=await read(b,'PROBLEM',args.problem,'DESCRIPTION');
    if(field.status!==200||field.body?.value!==description)throw Error('Shared problem description did not persist');
    await dialog.getByRole('button',{name:'Close'}).last().click();
    return {description,fieldRevision:field.body.fieldRevision,projection:field.body.projection};});
  await step(a,'contributor-a-sees-problem',async()=>{await openPlace(a,'media');
    const description=sharedDescription;
    await a.getByText(description,{exact:true}).first().waitFor({timeout:30000});
    const field=await read(a,'PROBLEM',args.problem,'DESCRIPTION');
    if(field.body?.value!==description)throw Error('Other contributor did not see saved description');
    return {description,projection:field.body.projection};});
  await step(a,'interrupted-name-draft-recovers',async()=>{
    await openPlace(a);
    await a.getByRole('button',{name:'Rename',exact:true}).click();
    const dialog=a.getByRole('dialog',{name:'Rename boulder'}),input=dialog.getByRole('textbox',{name:'Place name'});
    await input.click();await dialog.getByText('Editing',{exact:true}).waitFor({timeout:15000});
    const draft=`Rockdev E2E recovered boulder ${args.place.slice(0,8)} ${crypto.randomUUID().slice(0,6)}`;
    offlineRoles.add('contributor_a');await a.context().setOffline(true);
    try{
      await input.fill(draft);
      await dialog.getByText(/Draft saved on this device|Connection required; your draft stays on this device|Draft retained: Failed to fetch/u)
        .first().waitFor({timeout:10000});
      await dialog.getByRole('button',{name:'Close'}).last().click();
      const remote=await read(b,'PLACE',args.place,'NAME');
      if(remote.status!==200||remote.body?.value!==sharedName)
        throw Error('Interrupted draft changed server state before reconnection');
    }finally{await a.context().setOffline(false);offlineRoles.delete('contributor_a');}
    await openPlace(a);
    await a.getByRole('button',{name:'Rename',exact:true}).click();
    const resumed=a.getByRole('dialog',{name:'Rename boulder'}),nameInput=resumed.getByRole('textbox',{name:'Place name'});
    await a.waitForFunction(value=>document.querySelector('input[aria-label="Place name"]')?.value===value,draft,{timeout:15000});
    await nameInput.click();
    await resumed.getByText('Saved · Mergin projection pending').waitFor({timeout:30000});
    await resumed.getByRole('button',{name:'Close'}).last().click();
    let verified=null;
    for(let attempt=0;attempt<30;attempt++){
      const field=await read(b,'PLACE',args.place,'NAME');
      if(field.status===200&&field.body?.value===draft&&field.body.projection==='VERIFIED'){
        verified=field.body;break;}
      await b.waitForTimeout(1000);
    }
    if(!verified)throw Error('Recovered draft did not persist and reach Mergin VERIFIED');
    await openPlace(b);
    await b.getByText(draft,{exact:true}).first().waitFor({timeout:15000});
    return {draftRestored:true,serverValue:draft,projection:verified.projection,fieldRevision:verified.fieldRevision};
  });
}catch(error){events.push({name:'fatal',passed:false,error:String(error?.message??error).slice(0,250)});}
finally{for(const {context,profile} of sessions){await context.close();await rm(profile,{recursive:true,force:true});}
  const unexpected=requests.filter(r=>r.status>=400&&!expectedInterruptions.some(i=>i.kind==='response'&&i.role===r.role&&i.url===r.url));
  const report={browser:args.browser,events,requests,errors,expectedInterruptions,unexpected,
    failed:events.some(e=>!e.passed)||errors.length>0||unexpected.length>0};
  await writeFile(join(args.output,'trace.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  console.log(JSON.stringify({failed:report.failed,events:events.map(e=>({name:e.name,passed:e.passed})),errors,unexpected}));
  if(report.failed)process.exitCode=1;}

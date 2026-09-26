#!/usr/bin/env node
// Bounded public discovery diagnosis with a real Platform browser session.
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,rm,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';
import sharp from 'sharp';

const origin='https://rockdev.topomare.de';
const raw=process.argv.slice(2),args={};
if(raw.length%2)throw Error('Every option requires a value');
for(let i=0;i<raw.length;i+=2){const key=raw[i].replace(/^--/u,'');
  if(!['browser','credentials','output','role'].includes(key)||args[key])throw Error('Unknown or duplicate option');
  args[key]=raw[i+1];}
if(!['chromium','firefox'].includes(args.browser)||!['viewer','admin'].includes(args.role)||
  !['credentials','output'].every(key=>args[key]?.startsWith('/')&&resolve(args[key])===args[key]))
  throw Error('Usage: live-discovery-e2e.mjs --browser chromium|firefox --credentials PRIVATE_DIR --output NEW_PRIVATE_DIR --role viewer|admin');
process.umask(0o077);
if(await stat(args.output).then(()=>true,()=>false))throw Error('Evidence directory must be new');
await mkdir(args.output,{mode:0o700});
const file=await open(join(args.credentials,`${args.role}.json`),constants.O_RDONLY|constants.O_NOFOLLOW);
let credential;
try{const s=await file.stat();if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.geteuid()||s.size>4096)
  throw Error('Credential file is not private');credential=JSON.parse(await file.readFile('utf8'));}
finally{await file.close();}
if(credential.issuer!=='https://auth.topomare.de/realms/topomare')throw Error('Unexpected issuer');
function totp(seed){const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,acc=0;
  for(const char of seed.replace(/=+$/u,'').toUpperCase()){const digit=alphabet.indexOf(char);
    if(digit<0)throw Error('Invalid TOTP seed');acc=(acc<<5)|digit;bits+=5;
    if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}}
  const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',Buffer.from(bytes)).update(count).digest(),offset=digest.at(-1)&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');}
const profile=join(args.output,'.profile');
const browser=args.browser==='firefox'?firefox:chromium;
const context=await browser.launchPersistentContext(profile,{headless:true,
  ...(args.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}:{}),
  viewport:{width:1440,height:900}});
const page=context.pages()[0]??await context.newPage();
const events=[],requests=[],errors=[];let authenticated=false;
const clean=url=>{try{const value=new URL(url,origin);return value.origin+value.pathname;}catch{return 'invalid-url';}};
page.on('pageerror',error=>{if(authenticated)errors.push({kind:'pageerror',name:error.name});});
page.on('response',response=>{if(authenticated&&response.url().startsWith(origin))requests.push({url:clean(response.url()),status:response.status()});});
async function step(name,action){let passed=false,detail;
  try{detail=await action();passed=true;return detail;}
  finally{const screenshot=`${String(events.length+1).padStart(3,'0')}-${name}.png`;
    const screenshotError=await page.screenshot({path:join(args.output,screenshot),timeout:15000,animations:'disabled'})
      .then(()=>null,error=>String(error?.message??error).slice(0,160));
    events.push({name,passed:passed&&!screenshotError,screenshot,detail,...(screenshotError?{screenshotError}:{})});}}
try{
  await page.goto(origin,{waitUntil:'domcontentloaded',timeout:30000});
  await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();
  await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);
  await page.locator('#kc-login').click();await page.locator('#topomare-mfa-select-form').waitFor({timeout:30000});
  await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
  await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
  await page.waitForURL(url=>url.origin===origin,{timeout:45000});
  await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});authenticated=true;
  await step('candidate-public-read',async()=>{
    const result=await page.evaluate(async()=>{
      const query=new URLSearchParams({west:'-6.62',south:'41.94',east:'-6.54',north:'41.99',limit:'100',includeExcluded:'false'});
      const r=await fetch(`/api/v6/rockdev/detector/candidates/map?${query}`,{credentials:'same-origin',cache:'no-store'});
      const body=await r.json();return {status:r.status,keys:Object.keys(body),count:body.candidates?.length??null,
        first:body.candidates?.[0]?.candidateId??null,nextCursor:body.nextCursor??null};
    });
    if(result.status!==200||!result.count)throw Error('Candidate map returned no visible records');
    return result;
  });
  if(args.role==='viewer')await step('candidate-visible-map-layer',async()=>{
    await page.goto(`${origin}/?view=map&map=-6.584,41.966,14,0`,{waitUntil:'domcontentloaded'});
    const summary=page.locator('summary').filter({hasText:'Map & layers'}).first();
    await summary.waitFor({state:'visible',timeout:30000});
    if(!await summary.evaluate(element=>element.parentElement?.open===true))await summary.click();
    const canvas=page.locator('.site-map .maplibregl-canvas').first();
    await canvas.waitFor({state:'visible',timeout:30000});
    await page.waitForTimeout(1500);
    const before=await canvas.screenshot({path:join(args.output,'candidate-map-before.png')});
    const toggle=page.getByRole('switch',{name:'Show discovery candidates'});
    const responsePromise=page.waitForResponse(response=>response.url().includes('/v6/rockdev/detector/candidates/map?')&&response.status()===200,
      {timeout:30000});
    await toggle.click();
    await responsePromise;
    await page.waitForTimeout(1500);
    const after=await canvas.screenshot({path:join(args.output,'candidate-map-after.png')});
    const a=await sharp(before).ensureAlpha().raw().toBuffer(),b=await sharp(after).ensureAlpha().raw().toBuffer();
    let changed=0;for(let i=0;i<a.length;i+=4)
      if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>48)changed++;
    if(changed<80)throw Error('Candidate map layer did not visibly paint');
    return {changedPixels:changed};
  });
  if(args.role==='viewer')await step('candidate-detail-after-refresh',async()=>{
    const candidateId='8b7e81b1-b17d-5c4d-92ae-7bc8ec1f40fc';
    await page.goto(`${origin}/?view=map&candidate=${candidateId}&map=-6.584,41.966,14,0`,{waitUntil:'domcontentloaded'});
    await page.getByRole('heading',{name:'Review into a development place'}).waitFor({timeout:30000});
    await page.reload({waitUntil:'domcontentloaded'});
    await page.getByRole('heading',{name:'Review into a development place'}).waitFor({timeout:30000});
    return {candidateId,visible:true};
  });
  if(args.role==='viewer')await step('visual-candidate-source-image',async()=>{
    const candidateId='9ca7f6d0-cc50-502b-a89b-099aa31ef1ae';
    await page.goto(`${origin}/?view=map&candidate=${candidateId}&map=-6.58448,41.96640,14,0`,
      {waitUntil:'domcontentloaded'});
    await page.getByRole('heading',{name:'Review into a development place'}).waitFor({timeout:30000});
    await page.getByText('Detection evidence',{exact:true}).click();
    const button=page.getByRole('button',{name:'Inspect source image'}).first();
    await button.waitFor({state:'visible',timeout:15000});await button.click();
    const mapSummary=page.locator('summary').filter({hasText:'Map & layers'}).first();
    await mapSummary.waitFor({state:'visible',timeout:15000});
    if(!await mapSummary.evaluate(element=>element.parentElement?.open===true))await mapSummary.click();
    const rasterSummary=page.locator('summary').filter({hasText:'Raster maps'}).first();
    await rasterSummary.waitFor({state:'visible',timeout:15000});
    if(!await rasterSummary.evaluate(element=>element.parentElement?.open===true))await rasterSummary.click();
    await page.getByText('Candidate source is pinned',{exact:true}).waitFor({timeout:15000});
    const row=page.locator('.raster-layer-row').filter({hasText:'Candidate source image'}).first();
    await row.waitFor({state:'visible',timeout:15000}).catch(async error=>{
      const diagnostic=await page.evaluate(()=>({details:[...document.querySelectorAll('details')].map(item=>({
        text:item.querySelector('summary')?.textContent?.trim().slice(0,60),open:item.open})),
        rows:[...document.querySelectorAll('.raster-layer-row')].map(item=>item.textContent?.trim().slice(0,140)),
        pinned:document.body.textContent?.includes('Candidate source is pinned')}));
      await writeFile(join(args.output,'source-image-diagnostic.json'),JSON.stringify(diagnostic,null,2)+'\n',{mode:0o600});
      throw error;
    });
    await row.scrollIntoViewIfNeeded();
    const rowText=await row.innerText();
    const enabled=await row.getByRole('switch',{name:'Show Candidate source image'}).getAttribute('aria-checked');
    if(enabled!=='true'||rowText.includes('No published data'))throw Error('Candidate source image is unavailable in the live viewport');
    return {candidateId,sourceImageLayerVisible:true,enabled,rowText:rowText.slice(0,160)};
  });
  if(args.role==='admin')await step('admin-discovery-status',async()=>{
    await page.getByRole('button',{name:'Administration',exact:true}).click();
    await page.getByText('Discovery processing & learning',{exact:true}).click();
    await page.getByText(/discovery candidates · [\d,]+ completed jobs/u).first().waitFor({timeout:30000});
    return {statusVisible:true};
  });
  if(args.role==='admin')await step('admin-source-acquisition',async()=>{
    await page.getByText('Source acquisition',{exact:true}).first().click();
    await page.getByText('Secure DGT acquisition',{exact:true}).click();
    await page.getByText('Reviewed acquisition policies',{exact:true}).waitFor({timeout:30000});
    const featureFlaggedOff=await page.getByText('New DGT work is feature-flagged off',{exact:true}).isVisible();
    return {administrationVisible:true,reviewedPoliciesVisible:true,featureFlaggedOff};
  });
}catch(error){events.push({name:'fatal',passed:false,kind:error?.name??'Error',message:String(error?.message??error).slice(0,180)});}
finally{const report={browser:args.browser,role:args.role,authenticated,events,requests,errors,
  failed:events.some(event=>!event.passed)||errors.length>0||requests.some(request=>request.url.startsWith(`${origin}/api/`)&&request.status>=400)};
  await writeFile(join(args.output,'trace.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  await context.close();await rm(profile,{recursive:true,force:true});
  console.log(JSON.stringify({failed:report.failed,events:events.map(event=>({name:event.name,passed:event.passed,detail:event.detail}))}));
  if(report.failed)process.exitCode=1;}

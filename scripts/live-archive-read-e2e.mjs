#!/usr/bin/env node
// Public archived Browse/media verification. Fixture metadata and browser state stay private.
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,rm,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';

const origin='https://rockdev.topomare.de',raw=process.argv.slice(2),args={};
if(raw.length%2)throw Error('Every option requires a value');
for(let i=0;i<raw.length;i+=2){const key=raw[i].replace(/^--/u,'');
  if(!['browser','credentials','output','fixtures'].includes(key)||args[key])throw Error('Unknown or duplicate option');
  args[key]=raw[i+1];}
if(!['chromium','firefox'].includes(args.browser)||!['credentials','output','fixtures'].every(key=>
  args[key]?.startsWith('/')&&resolve(args[key])===args[key]))
  throw Error('Usage: live-archive-read-e2e.mjs --browser chromium|firefox --credentials PRIVATE_DIR --output NEW_PRIVATE_DIR --fixtures PRIVATE_JSON');
process.umask(0o077);
if(await stat(args.output).then(()=>true,()=>false))throw Error('Evidence directory must be new');
await mkdir(args.output,{mode:0o700});
async function privateJson(path){const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const s=await file.stat();if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.geteuid()||s.size>16_384)
    throw Error('Input file is not private');return JSON.parse(await file.readFile('utf8'));}
  finally{await file.close();}}
const credential=await privateJson(join(args.credentials,'viewer.json'));
const fixtures=await privateJson(args.fixtures);
if(credential.issuer!=='https://auth.topomare.de/realms/topomare'||!Array.isArray(fixtures)||fixtures.length<1||
  fixtures.some(item=>!/^[0-9a-f-]{36}$/u.test(item.placeId??'')||
    !/^[0-9a-f-]{36}$/u.test(item.problemId??'')||!/^Rockdev E2E /u.test(item.name??'')))
  throw Error('Credential or fixture manifest is invalid');
function totp(seed){const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,acc=0;
  for(const char of seed.replace(/=+$/u,'').toUpperCase()){const digit=alphabet.indexOf(char);
    if(digit<0)throw Error('Invalid TOTP seed');acc=(acc<<5)|digit;bits+=5;
    if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}}
  const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',Buffer.from(bytes)).update(count).digest(),offset=digest.at(-1)&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');}
const clean=url=>{try{const u=new URL(url,origin);return u.origin+u.pathname;}catch{return 'invalid-url';}};
const profile=join(args.output,'.profile'),browser=args.browser==='firefox'?firefox:chromium;
const context=await browser.launchPersistentContext(profile,{headless:true,
  ...(args.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}:{}),
  viewport:{width:1440,height:900},acceptDownloads:false});
const page=context.pages()[0]??await context.newPage(),events=[],requests=[],errors=[];
const starts=new WeakMap();let authenticated=false;
page.on('pageerror',error=>{if(authenticated)errors.push({kind:'pageerror',name:error.name});});
page.on('request',request=>{if(authenticated&&request.url().startsWith(origin))starts.set(request,performance.now());});
page.on('requestfinished',async request=>{const start=starts.get(request);if(start===undefined)return;
  requests.push({method:request.method(),url:clean(request.url()),
    status:await request.response().then(response=>response?.status()??null,()=>null),
    durationMs:Math.round(performance.now()-start),
    ...(new URL(request.url()).pathname.endsWith('/media')
      ? {includeArchived:new URL(request.url()).searchParams.get('includeArchived')} : {})});});
page.on('requestfailed',request=>{if(authenticated&&!/(?:ERR_ABORTED|NS_BINDING_ABORTED)/u.test(request.failure()?.errorText??''))
  errors.push({kind:'requestfailed',url:clean(request.url())});});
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
  for(const fixture of fixtures)await step(`archived-${fixture.placeId.slice(0,8)}`,async()=>{
    await page.goto(`${origin}/?view=browse&archive=ARCHIVED&mode=flat&place=${fixture.placeId}&tab=media`,
      {waitUntil:'domcontentloaded',timeout:30000});
    await page.locator('main[aria-label="Browse places, photos, problems and candidates"]').waitFor({timeout:30000});
    await page.getByRole('tab',{name:'Photos & Topos'}).waitFor({timeout:30000});
    const search=page.getByPlaceholder('Search Rockdev places, towns, beaches and POIs');
    await search.fill(fixture.name);
    await page.locator('main.place-inventory').getByText(fixture.name,{exact:true}).first().waitFor({timeout:30000});
    await page.locator('main.place-inventory').getByRole('button',{name:'Open',exact:true}).first().click();
    await page.getByRole('tab',{name:'Photos & Topos'}).waitFor({timeout:30000});
    const result=await page.evaluate(async({placeId,problemId})=>{
      const response=await fetch(`/api/v6/rockdev/places/${placeId}/media?boulderCharacteristicFilters=%5B%5D&problemCharacteristicFilters=%5B%5D&includeArchived=true`,
        {credentials:'same-origin',cache:'no-store'});
      const body=await response.json().catch(()=>null),photos=body?.boulders?.flatMap(boulder=>boulder.photos??[])??[];
      const problems=photos.flatMap(photo=>photo.drawing?.problems??[]);
      return {status:response.status,errorCode:typeof body?.error==='string'?body.error:null,
        photoCount:photos.length,archivedProblemCount:problems.filter(problem=>problem.archiveState==='ARCHIVED').length,
        target:problems.find(problem=>problem.id===problemId)??null,
        previewCount:photos.filter(photo=>photo.currentPreviewRevisionId).length};
    },fixture);
    if(result.status!==200||result.photoCount<1||result.archivedProblemCount<1||
      result.target?.archiveState!=='ARCHIVED'||result.target.lineDrawn===false||result.previewCount<1)
      throw Error(`Archived media receipts: status=${result.status} code=${result.errorCode} photos=${result.photoCount} archived=${result.archivedProblemCount} target=${result.target?.archiveState} drawn=${result.target?.lineDrawn} previews=${result.previewCount}`);
    const preview=page.locator('.photo-card img.boulder-photo').first();
    await preview.waitFor({state:'visible',timeout:30000});
    const pixels=await preview.evaluate(async element=>{if(!element.complete)await new Promise((resolve,reject)=>{
      element.addEventListener('load',resolve,{once:true});element.addEventListener('error',reject,{once:true});});
      return {width:element.naturalWidth,height:element.naturalHeight};});
    if(pixels.width<1||pixels.height<1)throw Error('Archived protected preview has no pixels');
    await page.reload({waitUntil:'domcontentloaded'});
    await page.locator('section.workspace-detail-panel').getByText(fixture.name,{exact:true}).first().waitFor({timeout:30000});
    await page.getByRole('tab',{name:'Photos & Topos'}).waitFor({timeout:30000});
    await page.locator('.photo-card img.boulder-photo').first().waitFor({state:'visible',timeout:30000});
    return {placeId:fixture.placeId,problemId:fixture.problemId,...result,previewPixels:pixels,visibleAfterRefresh:true};
  });
}catch(error){events.push({name:'fatal',passed:false,kind:error?.name??'Error',message:String(error?.message??error).slice(0,180)});}
finally{const reads=requests.filter(item=>item.method==='GET'&&item.url.startsWith(`${origin}/api/`))
    .map(item=>item.durationMs).sort((a,b)=>a-b),p95=reads.length?reads[Math.ceil(reads.length*.95)-1]:null;
  const report={browser:args.browser,authenticated,events,requests,errors,p95ReadMs:p95,
    failed:events.some(event=>!event.passed)||errors.length>0||requests.some(item=>item.url.startsWith(`${origin}/api/`)&&item.status>=400)};
  await writeFile(join(args.output,'trace.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
  await context.close();await rm(profile,{recursive:true,force:true});
  console.log(JSON.stringify({failed:report.failed,p95ReadMs:p95,events:events.map(event=>({name:event.name,passed:event.passed}))}));
  if(report.failed)process.exitCode=1;}

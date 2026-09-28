// Real public authentication, API data and visible map hit targets.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,writeFile,stat,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {chromium,firefox} from 'playwright-core';
import sharp from 'sharp';
import {DiscoveryScanCoverageSchema} from '@topomare/rockdev-contracts';
import {createCandidateUiProxy} from './live-candidate-ui-proxy.mjs';
const origin='https://rockdev.topomare.de',options={},run=promisify(execFile);
for(let i=2;i<process.argv.length;i+=2){
 const key=process.argv[i]?.replace(/^--/u,''),value=process.argv[i+1];
 assert.ok(['browser','credentials','output','candidate-ui','headed','role'].includes(key)&&value&&!options[key]);options[key]=value;
}
assert.ok(['chromium','firefox'].includes(options.browser));
for(const key of ['credentials','output'])assert.equal(options[key],resolve(options[key]));
process.umask(0o077);assert.equal(await stat(options.output).then(()=>true,()=>false),false,'Preserve earlier evidence');await mkdir(options.output,{mode:0o700});
assert.ok(['viewer','admin'].includes(options.role??'admin'));
const handle=await open(join(options.credentials,(options.role??'admin')+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
let credential;
try{const s=await handle.stat();assert.ok(s.isFile()&&s.nlink===1&&(s.mode&0o077)===0&&s.uid===process.geteuid()&&s.size<=4096);
 credential=JSON.parse(await handle.readFile('utf8'));}finally{await handle.close();}
assert.equal(credential.issuer,'https://auth.topomare.de/realms/topomare');
function totp(seed){const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,acc=0;
 for(const c of seed.replace(/=+$/u,'').toUpperCase()){const n=abc.indexOf(c);assert.ok(n>=0);acc=(acc<<5)|n;bits+=5;
  if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}}
 const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
 const digest=createHmac('sha1',Buffer.from(bytes)).update(count).digest(),offset=digest.at(-1)&15;
 return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');}
const proxy=options['candidate-ui']?await createCandidateUiProxy({root:options['candidate-ui'],privateDir:options.output}):null;
const profile=join(options.output,'.profile');await mkdir(profile,{mode:0o700});
if(proxy&&options.browser==='firefox'){
 await run('certutil',['-N','--empty-password','-d','sql:'+profile]);
 await run('certutil',['-A','-d','sql:'+profile,'-n','Rockdev candidate static CA','-t','C,,','-i',proxy.certificate]);
}
const context=await (options.browser==='chromium'?chromium:firefox).launchPersistentContext(profile,{headless:options.headed!=='true',
 viewport:{width:1440,height:900},...(proxy?{proxy:{server:proxy.server}}:{}),
 ...(options.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage',...(options.headed==='true'?['--enable-gpu','--ignore-gpu-blocklist']:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']),...(proxy?['--ignore-certificate-errors']:[])],ignoreHTTPSErrors:!!proxy}:{})});

const page=context.pages()[0],events=[],requests=[],errors=[];let failed=false,authenticated=false;
page.on('response',r=>{const u=new URL(r.url());if(authenticated&&u.origin===origin&&u.pathname.startsWith('/api/'))requests.push({path:u.pathname,status:r.status(),...(u.pathname.endsWith('/detector/coverage')?{query:u.search}:{}),at:Date.now()});});
page.on('pageerror',e=>{if(authenticated)errors.push({name:e.name,message:e.message.slice(0,180)});});
const reads=()=>requests.filter(r=>r.path.endsWith('/detector/coverage'));
const camera=()=>new URL(page.url()).searchParams.get('map')?.split(',').map(Number);
async function legend(open){const s=page.locator('.rockdev-map-legend > summary');await s.waitFor();if(await s.evaluate(e=>e.parentElement.open)!==open)await s.click();}
async function coverage(visible){await legend(true);const toggle=page.getByRole('switch',{name:'Show scan coverage',exact:true});if(await toggle.getAttribute('aria-checked')!==String(visible))await toggle.click();await legend(false);}
async function step(name,fn){let passed=false,detail;try{detail=await fn();passed=true;return detail;}finally{events.push({name,passed,detail});await page.screenshot({path:join(options.output,events.length+'-'+name+'.png'),mask:[page.locator('#username,#password,#topomare-mfa-code')]}).catch(()=>undefined);}}
async function changedPixels(a,b){const x=await sharp(a).removeAlpha().raw().toBuffer({resolveWithObject:true}),y=await sharp(b).removeAlpha().raw().toBuffer({resolveWithObject:true});assert.deepEqual(x.info,y.info);let count=0;for(let i=0;i<x.data.length;i+=3)if(Math.abs(x.data[i]-y.data[i])+Math.abs(x.data[i+1]-y.data[i+1])+Math.abs(x.data[i+2]-y.data[i+2])>48)count++;return count;}
let coverageData;
try{
 await page.goto(origin,{waitUntil:'domcontentloaded'});
 await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();
 await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);await page.locator('#kc-login').click();
 await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
 await page.locator('#topomare-mfa-code').waitFor();await new Promise(r=>setTimeout(r,30050-Date.now()%30000));
 await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
 await page.waitForURL(url=>url.origin===origin,{timeout:45000});authenticated=true;
 await page.goto(origin+'/?view=map&map=-9.09071,38.4402,14,0',{waitUntil:'domcontentloaded'});
 const canvas=page.locator('.site-map .maplibregl-canvas').first();await canvas.waitFor({state:'visible',timeout:45000});
 await page.locator('.rockdev-map-legend > summary').waitFor();await page.waitForTimeout(2000);
 await step('public-coverage-read-contract',async()=>{
  const result=await page.evaluate(async()=>{const q=new URLSearchParams({west:'-9.12',south:'38.42',east:'-9.06',north:'38.46',zoom:'14'});const r=await fetch('/api/v7/rockdev/detector/coverage?'+q,{credentials:'same-origin'});return {status:r.status,body:await r.json()};});
  assert.equal(result.status,200);coverageData=DiscoveryScanCoverageSchema.parse(result.body);assert.ok(coverageData.features.length>0);return {status:result.status,cells:coverageData.features.length,stages:[...new Set(coverageData.features.map(f=>f.properties.stage))]};
 });
 await step('places-switch-requests-and-renders-coverage',async()=>{
  await coverage(false);await page.waitForTimeout(1500);const before=await canvas.screenshot({path:join(options.output,'places-coverage-off.png')});
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v7/rockdev/detector/coverage',{timeout:20000});await coverage(true);const r=await response;assert.equal(r.status(),200);DiscoveryScanCoverageSchema.parse(await r.json());await page.waitForTimeout(1500);
  const after=await canvas.screenshot({path:join(options.output,'places-coverage-on.png')});const changed=await changedPixels(before,after);assert.ok(changed>1000,'Coverage did not paint visible cells');return {changedPixels:changed,status:r.status()};
 });
 if((options.role??'admin')==='admin')await step('administration-camera-refreshes-coverage',async()=>{
  await page.getByRole('button',{name:'Administration',exact:true}).click();const before=reads().length;
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v7/rockdev/detector/coverage',{timeout:20000});
  await page.locator('.site-map .maplibregl-ctrl-zoom-in').click();const r=await response;assert.equal(r.status(),200);assert.ok(reads().length>before);await page.waitForTimeout(1500);return {status:r.status(),zoom:camera()[2]};
 });
 await step('coverage-cell-tap-opens-details-and-preserves-camera',async()=>{
  const [lng,lat,zoom]=camera();const box=await canvas.boundingBox();assert.ok(box);const scale=512*2**zoom;
  const project=([x,y])=>[(x+180)/360*scale,(1-Math.log(Math.tan(y*Math.PI/180)+1/Math.cos(y*Math.PI/180))/Math.PI)/2*scale];
  const c=project([lng,lat]);const cell=coverageData.features.map(f=>({f,p:project(f.properties.center)})).find(({p})=>{const x=box.width/2+p[0]-c[0],y=box.height/2+p[1]-c[1];return x>120&&x<box.width-260&&y>140&&y<box.height-120&&Math.hypot(x-box.width/2,y-box.height/2)>100;});assert.ok(cell,'No coverage cell interior in viewport');
  const before=camera();await page.mouse.click(box.x+box.width/2+cell.p[0]-c[0],box.y+box.height/2+cell.p[1]-c[1]);
  await page.getByRole('heading',{name:'Discovery in selected area',exact:true}).waitFor({state:'visible',timeout:20000});assert.deepEqual(camera(),before);return {cellId:cell.f.id,cameraPreserved:true};
 });
 await step('coverage-off-removes-paint-and-stops-camera-reads',async()=>{
  const on=await canvas.screenshot();await coverage(false);await page.waitForTimeout(1200);const off=await canvas.screenshot({path:join(options.output,'coverage-off-final.png')});const changed=await changedPixels(on,off);assert.ok(changed>1000);
  const before=reads().length;await page.locator('.site-map .maplibregl-ctrl-zoom-out').click();await page.waitForTimeout(1800);assert.equal(reads().length,before);return {changedPixels:changed,noViewportRead:true};
 });
 await step('persisted-coverage-reloads-in-places',async()=>{
  await coverage(true);await page.waitForTimeout(1500);
  const response=page.waitForResponse(r=>new URL(r.url()).pathname==='/api/v7/rockdev/detector/coverage',{timeout:20000});
  await page.goto(origin+'/?view=map&map=-9.09071,38.4402,14,0',{waitUntil:'domcontentloaded'});const r=await response;assert.equal(r.status(),200);await legend(true);assert.equal(await page.getByRole('switch',{name:'Show scan coverage',exact:true}).getAttribute('aria-checked'),'true');await legend(false);return {status:r.status(),visibilityPersisted:true};
 });
 assert.deepEqual(errors,[]);assert.equal(requests.filter(r=>r.path.endsWith('/detector/coverage')&&r.status!==200).length,0);
}catch(e){failed=true;events.push({name:'failure',passed:false,message:String(e.message).slice(0,600)});await page.screenshot({path:join(options.output,'failure.png'),mask:[page.locator('#username,#password,#topomare-mfa-code')]}).catch(()=>undefined);}
finally{
 await writeFile(join(options.output,'report.json'),JSON.stringify({browser:options.browser,role:options.role??'admin',authenticated,failed,events,requests,errors,apiFixtures:false,fieldWrites:0,...(proxy?proxy.evidence():{})},null,2)+'\n',{mode:0o600});
 await context.close();await proxy?.close();await rm(profile,{recursive:true,force:true});console.log(JSON.stringify({failed,checks:events.map(({name,passed,detail})=>({name,passed,detail}))}));if(failed)process.exitCode=1;
}

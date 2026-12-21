// Real public authentication, API data and visible map hit targets.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,writeFile,stat,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {chromium,firefox} from 'playwright-core';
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

const page=context.pages()[0],events=[],layouts=[],mapRequests=[],errors=[];let failed=false,authenticated=false,monitoring=false,phase='startup';
await page.exposeBinding('rockdevLayoutFrame',(_source,row)=>{if(monitoring&&layouts.length<512)layouts.push({phase,...row});});
await page.addInitScript(()=>{
 if(location.origin!=='https://rockdev.topomare.de')return;let previous;
 const tick=()=>{const frame=document.querySelector('.rockdev-map-frame'),map=[...document.querySelectorAll('.site-map')].find(e=>e.clientHeight>0&&e.clientWidth>0);
  if(frame&&map){const f=frame.getBoundingClientRect(),m=map.getBoundingClientRect(),next={frame:[f.x,f.y],size:[m.width,m.height],scrollY:window.scrollY};
   const value=JSON.stringify(next);if(value!==previous){previous=value;void window.rockdevLayoutFrame({at:performance.now(),...next,headerHeight:document.querySelector('header')?.getBoundingClientRect().height,fontFamilies:[...new Set([...document.fonts].map(f=>f.family+':'+f.status))],uiFont:document.querySelector(':is([data-ui=text],[data-ui=title],[data-ui=paragraph],[data-ui=link])')?getComputedStyle(document.querySelector(':is([data-ui=text],[data-ui=title],[data-ui=paragraph],[data-ui=link])')).fontFamily:null});}}
  requestAnimationFrame(tick);
 };requestAnimationFrame(tick);
});
page.on('request',r=>{const u=new URL(r.url());if(monitoring&&u.origin===origin&&u.pathname==='/api/v1/rockdev/map-nodes/viewport')mapRequests.push({phase,zoom:Number(u.searchParams.get('zoom'))});});
page.on('pageerror',e=>{if(authenticated)errors.push({name:e.name,message:e.message.slice(0,180)});});
const camera=()=>new URL(page.url()).searchParams.get('map')?.split(',').map(Number);
async function geometry(){return page.locator('.rockdev-map-frame').evaluate(e=>{const f=e.getBoundingClientRect(),m=[...e.querySelectorAll('.site-map')].find(x=>x.clientHeight>0).getBoundingClientRect();return {frame:[f.x,f.y],size:[m.width,m.height],scrollY:window.scrollY};});}
async function step(name,fn){phase=name;let passed=false,detail;try{detail=await fn();passed=true;return detail;}finally{events.push({name,passed,detail});await page.screenshot({path:join(options.output,events.length+'-'+name+'.png'),mask:[page.locator('#username,#password,#topomare-mfa-code')]}).catch(()=>undefined);}}
async function zoomTo(zoom){for(let i=0;i<16&&Math.abs(camera()[2]-zoom)>.06;i++){const before=camera()[2],direction=before<zoom?'in':'out';await page.locator('.maplibregl-ctrl-zoom-'+direction).click();await page.waitForFunction(({before,direction})=>{const z=Number(new URL(location.href).searchParams.get('map').split(',')[2]);return direction==='in'?z>before+.85:z<before-.85;},{before,direction});await page.waitForTimeout(300);}assert.ok(Math.abs(camera()[2]-zoom)<.06);}
try{
 await page.goto(origin,{waitUntil:'domcontentloaded'});
 await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();
 await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);await page.locator('#kc-login').click();
 await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
 await page.locator('#topomare-mfa-code').waitFor();await new Promise(r=>setTimeout(r,30050-Date.now()%30000));
 await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
 await page.waitForURL(url=>url.origin===origin,{timeout:45000});authenticated=true;
 monitoring=true;
 await page.goto(origin+'/?view=map&map=-9.09071,38.4402,12,0',{waitUntil:'domcontentloaded'});
 const canvas=page.locator('.site-map .maplibregl-canvas').first();await canvas.waitFor({state:'visible',timeout:45000});await page.locator('.rockdev-map-legend > summary').waitFor();await page.waitForTimeout(1800);
 await step('saved-map-url-has-no-overview-flash',async()=>{assert.ok(mapRequests.length);assert.ok(mapRequests.every(r=>Math.abs(r.zoom-12)<.01),'Startup requested a different map zoom');assert.ok(layouts.length);const first=layouts[0],current=await geometry();assert.deepEqual(current,{frame:first.frame,size:first.size,scrollY:first.scrollY},'Startup shifted the map frame');return {firstZoom:mapRequests[0].zoom,frame:current,frameChanges:layouts.length};});
 const before=await geometry();
 await step('zoom-notice-does-not-shift-frame',async()=>{await zoomTo(6);await page.getByText('Zoom into a smaller area to load places. Search is available across all locations.',{exact:true}).waitFor({timeout:20000});assert.deepEqual(await geometry(),before);return {zoom:camera()[2],frameUnchanged:true};});
 await step('notice-removal-does-not-shift-frame',async()=>{await zoomTo(10);await page.getByText('Zoom into a smaller area to load places. Search is available across all locations.',{exact:true}).waitFor({state:'hidden',timeout:20000});assert.deepEqual(await geometry(),before);return {zoom:camera()[2],frameUnchanged:true};});
 await step('switching-2d-and-3d-preserves-frame',async()=>{const legend=page.locator('.rockdev-map-legend > summary');await legend.click();const control=page.getByRole('switch',{name:'Enable Google 3D view',exact:true});assert.ok(await control.isEnabled());await control.click();await page.locator('gmp-map-3d').waitFor({state:'visible',timeout:30000});await page.getByText('Loading Google 3D…',{exact:true}).waitFor({state:'hidden',timeout:30000});await page.waitForTimeout(1500);assert.deepEqual(await geometry(),before);await control.click();await page.waitForTimeout(800);assert.deepEqual(await geometry(),before);await legend.click();return {frameUnchanged:true,realGoogleSdk:true,typography:await page.evaluate(()=>({fonts:[...new Set([...document.fonts].map(f=>f.family+':'+f.status))],uiFont:getComputedStyle(document.querySelector(':is([data-ui=text],[data-ui=title],[data-ui=paragraph],[data-ui=link])')).fontFamily}))};});
 assert.ok(layouts.every(row=>JSON.stringify(row.frame)===JSON.stringify(before.frame)&&JSON.stringify(row.size)===JSON.stringify(before.size)&&row.scrollY===before.scrollY),'A transient map frame shift occurred');
 await step('scrolled-short-view-does-not-resize-map',async()=>{await page.setViewportSize({width:1440,height:480});await page.waitForTimeout(800);const short=await geometry();await page.evaluate(()=>window.scrollTo(0,120));await page.waitForTimeout(200);assert.ok(await page.evaluate(()=>window.scrollY>0));await page.locator('.rockdev-map-legend > summary').click();await page.waitForTimeout(700);assert.deepEqual((await geometry()).size,short.size);await page.locator('.rockdev-map-legend > summary').click();await page.waitForTimeout(400);assert.deepEqual((await geometry()).size,short.size);return {mapSize:short.size,scrollY:(await geometry()).scrollY};});
 assert.deepEqual(errors,[]);
}catch(e){failed=true;events.push({name:'failure',passed:false,message:String(e.message).slice(0,600)});await page.screenshot({path:join(options.output,'failure.png'),mask:[page.locator('#username,#password,#topomare-mfa-code')]}).catch(()=>undefined);}
finally{await writeFile(join(options.output,'report.json'),JSON.stringify({browser:options.browser,authenticated,failed,events,layouts,mapRequests,errors,apiFixtures:false,fieldWrites:0,...(proxy?proxy.evidence():{})},null,2)+'\n',{mode:0o600});await context.close();await proxy?.close();await rm(profile,{recursive:true,force:true});console.log(JSON.stringify({failed,checks:events.map(({name,passed,detail})=>({name,passed,detail}))}));if(failed)process.exitCode=1;}

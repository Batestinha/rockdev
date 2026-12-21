#!/usr/bin/env node
// Real public accounts and APIs. Optional proxy changes static candidate assets only.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {execFile} from 'node:child_process';
import {constants} from 'node:fs';
import {mkdir,open,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {promisify} from 'node:util';
import {chromium,firefox} from 'playwright-core';
import sharp from 'sharp';
import {createCandidateUiProxy} from './live-candidate-ui-proxy.mjs';
const startAddBoulder=async page=>{
  // Add opens a menu when several intents are permitted, or starts directly when only one is.
  await page.getByRole('button',{name:/^(Add|Add boulder)$/}).first().click();
  const item=page.getByRole('menuitem',{name:'Add boulder',exact:true});
  if(await item.waitFor({timeout:3000}).then(()=>true,()=>false))await item.click();
  await page.getByRole('heading',{name:'Add boulder',exact:true}).waitFor();
};
const choosePositionSource=async(page,label)=>page.locator('.create-location-card [data-ui=segmented]').getByText(label,{exact:true}).click();


const origin='https://rockdev.topomare.de',options={};
for(let i=2;i<process.argv.length;i+=2){const name=process.argv[i]?.replace(/^--/u,''),value=process.argv[i+1];
  assert.ok(['browser','credentials','output','candidate-ui','role','mobile'].includes(name)&&value&&!options[name]);options[name]=value;}
assert.ok(['chromium','firefox'].includes(options.browser));
assert.ok(['viewer','contributor_a','contributor_b','admin'].includes(options.role));
for(const key of ['credentials','output'])assert.ok(options[key]?.startsWith('/')&&resolve(options[key])===options[key]);
if(options['candidate-ui'])assert.ok(options['candidate-ui'].startsWith('/')&&resolve(options['candidate-ui'])===options['candidate-ui']);
assert.ok(!options.mobile||options.mobile==='true');process.umask(0o077);
await mkdir(options.output,{mode:0o700});
const handle=await open(join(options.credentials,options.role+'.json'),constants.O_RDONLY|constants.O_NOFOLLOW);let credential;
try{const s=await handle.stat();assert.ok(s.isFile()&&s.nlink===1&&(s.mode&0o077)===0&&s.uid===process.geteuid()&&s.size<=4096);
  credential=JSON.parse(await handle.readFile('utf8'));}finally{await handle.close();}
assert.equal(credential.issuer,'https://auth.topomare.de/realms/topomare');
function totp(seed){const abc='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567',bytes=[];let bits=0,acc=0;
  for(const c of seed.replace(/=+$/u,'').toUpperCase()){const n=abc.indexOf(c);assert.ok(n>=0);acc=(acc<<5)|n;bits+=5;
    if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}}
  const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const hash=createHmac('sha1',Buffer.from(bytes)).update(count).digest(),at=hash.at(-1)&15;
  return String((hash.readUInt32BE(at)&0x7fffffff)%1000000).padStart(6,'0');}
const proxy=options['candidate-ui']?await createCandidateUiProxy({root:options['candidate-ui'],privateDir:options.output}):undefined;
const profile=join(options.output,'.profile');await mkdir(profile,{mode:0o700});
if(options.browser==='firefox'&&proxy){const run=promisify(execFile);
  await run('certutil',['-N','--empty-password','-d','sql:'+profile]);
  await run('certutil',['-A','-d','sql:'+profile,'-n','Rockdev candidate static CA','-t','C,,','-i',proxy.certificate]);}
const engine=options.browser==='firefox'?firefox:chromium;
const context=await engine.launchPersistentContext(profile,{headless:true,
  ...(proxy?{proxy:{server:proxy.server}}:{}),
  viewport:options.mobile?{width:390,height:844}:{width:1440,height:900},
  ...(options.mobile?{hasTouch:true,isMobile:options.browser==='chromium'}:{}),
  ...(options.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',
    args:['--no-sandbox','--disable-dev-shm-usage',...(proxy?['--ignore-certificate-errors']:[])],...(proxy?{ignoreHTTPSErrors:true}:{})}:{}),});
const page=context.pages()[0],events=[],requests=[],errors=[];let stage='login',failure;
page.setDefaultTimeout(45000);
page.on('pageerror',error=>errors.push({name:error.name}));
page.on('response',async response=>{const url=new URL(response.url());if(url.origin===origin&&url.pathname.startsWith('/api/')){
  const record={method:response.request().method(),path:url.pathname,status:response.status()};requests.push(record);
  if(response.status()>=400){const body=await response.json().catch(()=>null);
    if(typeof body?.error==='string'&&/^[a-z0-9_:-]{1,100}$/u.test(body.error))record.error=body.error;
  }
}});
const report=async()=>writeFile(join(options.output,'report.json'),JSON.stringify({browser:options.browser,role:options.role,mobile:!!options.mobile,
  events,requests,errors,failure,...(proxy?proxy.evidence():{candidateStaticProxy:false,publicGatewayApis:true}),apiFixtures:false},null,2)+'\n',{mode:0o600});
async function step(name,action){stage=name;const start=performance.now();try{const detail=await action();events.push({name,passed:true,durationMs:Math.round(performance.now()-start),detail});
  console.log(JSON.stringify({step:name,passed:true}));return detail;}catch(error){events.push({name,passed:false});throw error;}
  finally{await page.screenshot({path:join(options.output,String(events.length).padStart(3,'0')+'-'+name+'.png'),
    mask:[page.locator('#username,#password,#topomare-mfa-code,input[type="password"]')]}).catch(()=>undefined);await report();}}
const snapshot=async()=>({map:new URL(page.url()).searchParams.get('map'),frame:await page.locator('.maplibregl-map').first().boundingBox(),
  count:await page.locator('.maplibregl-map').count()});
try{
  await step('real-role-login',async()=>{
    await page.goto(origin,{waitUntil:'domcontentloaded'});await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();
    await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);await page.locator('#kc-login').click();
    await page.locator('#topomare-mfa-select-form').waitFor();await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
    await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
    await page.waitForURL(url=>url.origin===origin);await page.getByRole('navigation',{name:'Views'}).waitFor();
    return {role:options.role};
  });
  if(options.role!=='viewer')await step('proposal-menu-readback',async()=>{
    await startAddBoulder(page);await choosePositionSource(page,'Coordinates');
    assert.equal(await page.getByLabel('Longitude',{exact:true}).isVisible(),true);
    assert.equal(await page.getByLabel('Latitude',{exact:true}).isVisible(),true);
    return {bothProposalChoicesVisible:true,coordinateFormOpened:true};
  });
  await step('mapped-raster-and-parent-filter',async()=>{
    await page.goto(origin+'/?view=map&map=-9.087,38.443,13,0',{waitUntil:'domcontentloaded'});
    const legend=page.locator('.rockdev-map-legend');await legend.locator(':scope > summary').click();
    await page.getByText('Raster maps',{exact:true}).click();
    const received=page.waitForResponse(response=>new URL(response.url()).pathname.includes('/geology/rock-types/tiles/')&&response.ok(),{timeout:90000});
    await page.getByRole('switch',{name:'Show Rock types',exact:true}).click();
    const response=await received,packet=await response.json();assert.equal(packet.schemaVersion,1);assert.ok(packet.dictionary.length>0);
    await page.waitForTimeout(2000);
    const before=await snapshot(),canvas=page.locator('.maplibregl-canvas').first();
    const tree=page.getByRole('region',{name:'Rock-type filters',exact:true});
    assert.ok((await legend.boundingBox()).width<=238);
    // Keep changed checkboxes outside both screenshots: only map pixels count.
    await legend.locator(':scope > summary').click();const colored=await canvas.screenshot();
    await legend.locator(':scope > summary').click();await tree.getByRole('button',{name:'None',exact:true}).click();
    await legend.locator(':scope > summary').click();await page.waitForTimeout(1500);const blank=await canvas.screenshot();
    const a=await sharp(colored).removeAlpha().raw().toBuffer(),b=await sharp(blank).removeAlpha().raw().toBuffer();assert.equal(a.length,b.length);
    let changedPixels=0;for(let i=0;i<a.length;i+=3)if(Math.abs(a[i]-b[i])+Math.abs(a[i+1]-b[i+1])+Math.abs(a[i+2]-b[i+2])>48)changedPixels++;
    assert.ok(changedPixels>10000,'Mapped raster must change visible map pixels');
    await writeFile(join(options.output,'mapped-rock-pixels.png'),colored,{mode:0o600});await writeFile(join(options.output,'no-rock-pixels.png'),blank,{mode:0o600});
    await legend.locator(':scope > summary').click();await tree.getByRole('checkbox',{name:'Sedimentary',exact:true}).check();await page.waitForTimeout(1500);
    assert.deepEqual(await snapshot(),before,'Filtering must preserve map frame and camera');
    await tree.getByLabel('Search rock types',{exact:true}).fill('calcário');
    await tree.getByRole('checkbox',{name:'Limestone',exact:true}).uncheck();await tree.getByLabel('Search rock types',{exact:true}).fill('');
    assert.equal(await tree.getByRole('checkbox',{name:'Sedimentary',exact:true}).evaluate(e=>e.indeterminate),true);
    await tree.getByRole('button',{name:'All',exact:true}).click();
    const failures=requests.filter(request=>request.path.includes('/geology/rock-types/tiles/')&&request.status>=400);
    assert.deepEqual(failures,[]);assert.deepEqual(errors,[]);
    return {mappedUnits:packet.dictionary.length,originalScales:[...new Set(packet.dictionary.flatMap(group=>group.units.map(unit=>unit.scale)))],
      visibleRasterPixels:true,changedPixels,bilingualSearch:true,triStateParent:true,mapFrameAndCameraStable:true};
  });
  await step('inspect-original-mapped-unit',async()=>{
    await page.getByRole('button',{name:'Inspect layer',exact:true}).click();
    await page.locator('.rockdev-map-legend > summary').click();
    const canvas=page.locator('.maplibregl-canvas').first(),box=await canvas.boundingBox();
    await canvas.click({position:{x:box.width/2,y:box.height/2}});
    await page.locator('.rockdev-map-legend > summary').click();
    const inspection=page.getByLabel('Layer inspection',{exact:true});await inspection.waitFor({timeout:90000});
    assert.match(await inspection.innerText(),/1:[\d,.]+/u);
    return {mappedNameAndOriginalScaleVisible:true};
  });
  if(options.role==='viewer')await step('viewer-remains-read-only',async()=>{
    const propose=page.getByRole('button',{name:/^(Add|Add boulder)$/});
    assert.ok(await propose.count()===0||await propose.isDisabled());return {writeControlsUnavailable:true};
  });
}catch(error){failure={stage,name:error.name,message:String(error.message).slice(0,350)};process.exitCode=1;
  await page.screenshot({path:join(options.output,'failure.png'),mask:[page.locator('#username,#password,#topomare-mfa-code,input[type="password"]')]}).catch(()=>undefined);
}finally{await report();await context.close();await proxy?.close();await rm(profile,{recursive:true,force:true});}

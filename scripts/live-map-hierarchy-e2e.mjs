// Real public authentication, API data and visible map hit targets.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {chromium,firefox} from 'playwright-core';
import {buildMapNodesV1} from '@topomare/rockdev-contracts';
import {createCandidateUiProxy} from './live-candidate-ui-proxy.mjs';
const origin='https://rockdev.topomare.de',options={},run=promisify(execFile);
for(let i=2;i<process.argv.length;i+=2){
 const key=process.argv[i]?.replace(/^--/u,''),value=process.argv[i+1];
 assert.ok(['browser','credentials','output','candidate-ui','explore-only'].includes(key)&&value&&!options[key]);options[key]=value;
}
assert.ok(['chromium','firefox'].includes(options.browser));
for(const key of ['credentials','output'])assert.equal(options[key],resolve(options[key]));
process.umask(0o077);await mkdir(options.output,{mode:0o700});
const handle=await open(join(options.credentials,'viewer.json'),constants.O_RDONLY|constants.O_NOFOLLOW);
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
const context=await (options.browser==='chromium'?chromium:firefox).launchPersistentContext(profile,{headless:true,
 viewport:{width:1440,height:900},...(proxy?{proxy:{server:proxy.server}}:{}),
 ...(options.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage',...(proxy?['--ignore-certificate-errors']:[])],ignoreHTTPSErrors:!!proxy}:{})});
const page=context.pages()[0],events=[],mapReads=[];let failed=false,viewportReadStart=0;
page.on('response',async response=>{
 if(new URL(response.url()).pathname!=='/api/v1/rockdev/map-nodes/viewport')return;
 const read={zoom:Number(new URL(response.url()).searchParams.get('zoom')),status:response.status()};mapReads.push(read);
 if(response.ok())try{read.nodes=(await response.json()).nodes;}catch{}
});
async function mapReady(zoom){
 for(let i=0;i<60;i++){
  if(mapReads.slice(viewportReadStart).some(r=>Math.abs(r.zoom-zoom)<.01&&r.status===200&&Array.isArray(r.nodes))&&
   await page.locator('.rockdev-results').getAttribute('aria-busy')==='false'){
    await page.waitForTimeout(700);return;
  }
  await page.waitForTimeout(500);
 }
 throw Error('Visible map data did not settle at zoom '+zoom);
}
const report=()=>writeFile(join(options.output,'report.json'),JSON.stringify({browser:options.browser,failed,events,
 ...(proxy?proxy.evidence():{}),apiFixtures:false,mapReads},null,2)+'\n',{mode:0o600});
async function step(name,action){let passed=false,detail;try{detail=await action();passed=true;return detail;}
 finally{events.push({name,passed,detail});await page.screenshot({path:join(options.output,events.length+'-'+name+'.png'),
  mask:[page.locator('#username,#password,#topomare-mfa-code')]}).catch(()=>undefined);await report();}}
// Compare at the precision persisted by WorkspaceMap, including initial URLs
// whose input coordinates may contain more decimals than the saved camera.
const camera=()=>new URL(page.url()).searchParams.get('map')?.split(',').map(value=>Number(Number(value).toFixed(5)));
function project([lon,lat],zoom){const scale=512*2**zoom,radians=lat*Math.PI/180;
 return [(lon+180)/360*scale,(1-Math.log(Math.tan(radians)+1/Math.cos(radians))/Math.PI)/2*scale];}
async function tap(place){const before=camera(),canvas=page.locator('.site-map .maplibregl-canvas').first(),box=await canvas.boundingBox();
 assert.ok(box);const read=mapReads.slice(viewportReadStart).findLast(read=>Math.abs(read.zoom-before[2])<.01&&read.nodes);
 const node=read?.nodes.find(node=>node.kind==='PLACE'&&node.placeId===place.placeId);
 const coordinate=options['candidate-ui']?(place.kind==='BOULDER'?place.location:place.labelPoint).coordinates:node?.point;
 assert.ok(coordinate,'Expected named place is missing from the shared feed');
 if(!options['candidate-ui'])assert.ok(read.nodes.every(node=>node.kind==='PLACE'),'Places must never have numbered groups');
 const center=project(before,before[2]),point=project(coordinate,before[2]);
 await page.mouse.click(box.x+box.width/2+point[0]-center[0],box.y+box.height/2+point[1]-center[1]);
 const chooser=page.getByRole('dialog',{name:'Choose an overlapping place',exact:true});
 // Every coincident marker remains reachable through the accessible named chooser.
 await page.waitForTimeout(250);
 if(await chooser.isVisible())await chooser.getByRole('button',{name:place.name+' · '+place.kind,exact:true}).click();
 const panel=page.locator('.workspace-detail-panel').filter({has:page.getByRole('heading',{name:place.name,exact:true})});
 await panel.waitFor({state:'visible',timeout:20000});assert.deepEqual(camera(),before,'Inspection moved the camera');
 return panel;}
try{
 await page.goto(origin,{waitUntil:'domcontentloaded'});
 await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click();
 await page.locator('#username').fill(credential.username);await page.locator('#password').fill(credential.password);await page.locator('#kc-login').click();
 await page.locator('input[name="method"][value="totp"]').check();await page.locator('#topomare-mfa-continue').click();
 await page.locator('#topomare-mfa-code').waitFor();await new Promise(r=>setTimeout(r,30050-Date.now()%30000));
 await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));await page.locator('#topomare-mfa-verify').click();
 await page.waitForURL(url=>url.origin===origin,{timeout:45000});
 const places=await step('public-hierarchy-data',async()=>page.evaluate(async()=>{
  const q=new URLSearchParams({west:'-9.12',east:'-9.06',south:'38.42',north:'38.46',zoom:'10',limit:'5000',archive:'ACTIVE'});
  const r=await fetch('/api/v1/rockdev/map-nodes/viewport?'+q,{credentials:'same-origin'});if(!r.ok)throw Error('Public hierarchy read failed');return (await r.json()).places;
 }));
 const byId=new Map(places.map(p=>[p.placeId,p])),boulder=places.find(p=>p.name==='Bloco dos Amores');assert.ok(boulder);
 const chain=[boulder];while(chain[0].parentPlaceId)chain.unshift(byId.get(chain[0].parentPlaceId));
 assert.deepEqual(chain.map(p=>p.kind),['REGION','AREA','SECTOR','BOULDER']);
 const zooms=chain.map((place,index)=>{
  const visible=[];for(let z=8;z<=22;z++)if(buildMapNodesV1(places,z).some(n=>n.kind==='PLACE'&&n.placeId===place.placeId))visible.push(z);
  assert.ok(visible.length,'A hierarchy level was skipped');return index===chain.length-1?visible[0]:visible.at(-1);
 });
 const center=boulder.location.coordinates;
 viewportReadStart=mapReads.length;await page.goto(origin+'/?view=map'+(options['explore-only']==='true'?'&place='+chain[0].placeId:'')+'&map='+[...center,zooms[0],0].join(','),{waitUntil:'domcontentloaded'});
 await page.locator('.maplibregl-canvas').first().waitFor();await mapReady(zooms[0]);await page.waitForTimeout(2500);
 for(const index of options['explore-only']==='true'?[]:[0,1,2,3,2,1,0])await step('manual-'+chain[index].kind.toLowerCase()+'-'+events.length,async()=>{
  while(Math.abs(camera()[2]-zooms[index])>.01){
   const before=camera(),direction=before[2]<zooms[index]?'in':'out';
   await page.locator('.maplibregl-ctrl-zoom-'+direction).click();
   await page.waitForFunction(({zoom,direction})=>{
    const current=Number(new URL(location.href).searchParams.get('map')?.split(',')[2]);
    return direction==='in'?current>=zoom+.99:current<=zoom-.99;
   },{zoom:before[2],direction});await page.waitForTimeout(700);
   assert.ok(Math.abs(camera()[0]-before[0])<.00001&&Math.abs(camera()[1]-before[1])<.00001,'Manual zoom moved the center');
  }
  await mapReady(zooms[index]);await tap(chain[index]);
  return {placeId:chain[index].placeId,kind:chain[index].kind,zoom:zooms[index],visibleAndTappable:true,inspectionPreservedCamera:true};
 });
 for(const [index,zoom] of [[0,12.60469],[1,14.84809],[2,16.85221]])await step('screenshot-boundary-'+chain[index].kind.toLowerCase(),async()=>{
  viewportReadStart=mapReads.length;await page.goto(origin+'/?view=map&map='+[...center,zoom,0].join(','),{waitUntil:'domcontentloaded'});
  await page.locator('.maplibregl-canvas').first().waitFor();await mapReady(zoom);await tap(chain[index]);
  return {zoom,kind:chain[index].kind,visibleAndTappable:true,noNumberedPlaceGroups:true};
 });
 // Return to Region for an explicit, one-level Explore action.
 viewportReadStart=mapReads.length;await page.goto(origin+'/?view=map&map='+[...center,zooms[0],0].join(','),{waitUntil:'domcontentloaded'});
 await page.locator('.maplibregl-canvas').first().waitFor();await mapReady(zooms[0]);await tap(chain[0]);
 await step('explore-one-level',async()=>{
  const panel=page.locator('.workspace-detail-panel').filter({has:page.getByRole('heading',{name:chain[0].name,exact:true})});
  await panel.waitFor({state:'visible'});
  await panel.getByRole('button',{name:'Explore children',exact:true}).click();
  await page.waitForFunction(z=>Number(new URL(location.href).searchParams.get('map')?.split(',')[2])>z,zooms[0]);
  await mapReady(camera()[2]);await tap(chain[1]);return {revealed:'AREA',zoom:camera()[2],visibleAndTappable:true};
 });
}catch(error){failed=true;events.push({name:'fatal',passed:false,kind:error.name,message:String(error.message).slice(0,1200),camera:camera(),controls:await page.locator('.maplibregl-ctrl-zoom-in').count().catch(()=>null)});}
finally{await report();await context.close();if(proxy)await proxy.close();}
console.log(JSON.stringify({failed,events:events.map(({name,passed})=>({name,passed}))}));if(failed)process.exitCode=1;

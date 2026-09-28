// Real public authentication, API data and visible map hit targets.
import assert from 'node:assert/strict';
import {createHmac} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,writeFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {chromium,firefox} from 'playwright-core';
import sharp from 'sharp';
import {buildMapNodesV1} from '@topomare/rockdev-contracts';
import {createCandidateUiProxy} from './live-candidate-ui-proxy.mjs';
const origin='https://rockdev.topomare.de',options={},run=promisify(execFile);
for(let i=2;i<process.argv.length;i+=2){
 const key=process.argv[i]?.replace(/^--/u,''),value=process.argv[i+1];
 assert.ok(['browser','credentials','output','candidate-ui','headed','journey'].includes(key)&&value&&!options[key]);options[key]=value;
}
assert.ok(['chromium','firefox'].includes(options.browser));assert.ok(['full','explore'].includes(options.journey??'full'));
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
const context=await (options.browser==='chromium'?chromium:firefox).launchPersistentContext(profile,{headless:options.headed!=='true',
 viewport:{width:1440,height:900},...(proxy?{proxy:{server:proxy.server}}:{}),
 ...(options.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage',...(options.headed==='true'?['--enable-gpu','--ignore-gpu-blocklist']:['--enable-unsafe-swiftshader','--use-gl=angle','--use-angle=swiftshader']),...(proxy?['--ignore-certificate-errors']:[])],ignoreHTTPSErrors:!!proxy}:{})});
const page=context.pages()[0],events=[],mapReads=[],admissions=[],providerRequests=[],consoleCodes=[],providerStatuses=[],zoomMoves=[],pointerTargets=[],inspectionCameras=[];let failed=false,googleDiagnostics,exploreDiagnostic;const childReads=[],providerResponseCounts=new Map(),providerFailureCounts=new Map();
page.on('response',r=>{if(new URL(r.url()).pathname==='/api/v4/rockdev/places/children')void r.json().then(b=>childReads.push({status:r.status(),places:b.places?.map(p=>({placeId:p.placeId,kind:p.kind,labelPoint:p.labelPoint,location:p.location}))})).catch(()=>undefined);});
const providerPath=u=>u.pathname.split('=')[0].slice(0,100);
page.on('response',response=>{const u=new URL(response.url());if(u.hostname.endsWith('.googleapis.com')){const detail={host:u.hostname,path:providerPath(u),status:response.status()},key=JSON.stringify(detail);if(providerStatuses.length<512)providerStatuses.push(detail);if(providerResponseCounts.has(key)||providerResponseCounts.size<128)providerResponseCounts.set(key,(providerResponseCounts.get(key)??0)+1);}if(u.pathname==='/api/v1/rockdev/maps/google-3d/loads')admissions.push({status:response.status()});});
page.on('requestfailed',request=>{const u=new URL(request.url());if(!u.hostname.endsWith('.googleapis.com'))return;const key=JSON.stringify({host:u.hostname,path:providerPath(u),error:request.failure()?.errorText.slice(0,100)});if(providerFailureCounts.has(key)||providerFailureCounts.size<128)providerFailureCounts.set(key,(providerFailureCounts.get(key)??0)+1);});
page.on('request',request=>{const u=new URL(request.url());if((u.hostname.endsWith('.googleapis.com')||u.hostname.endsWith('.gstatic.com'))&&providerRequests.length<512)providerRequests.push({host:u.hostname,path:providerPath(u)});});
page.on('console',message=>{const code=message.text().match(/(?:InvalidKey|ApiNotActivated|RefererNotAllowed|BillingNotEnabled|OverQuota)MapError/u)?.[0];if(code)consoleCodes.push(code);});
page.on('response',response=>{if(new URL(response.url()).pathname==='/api/v1/rockdev/map-nodes/viewport')
 mapReads.push({zoom:Number(new URL(response.url()).searchParams.get('zoom')),status:response.status()});});
async function mapReady(zoom){
 for(let i=0;i<60;i++){
  if(mapReads.some(r=>Math.abs(r.zoom-zoom)<.01&&r.status===200)&&
   await page.locator('.rockdev-results').getAttribute('aria-busy')==='false'){
    await page.waitForTimeout(700);return;
  }
  await page.waitForTimeout(500);
 }
 throw Error('Visible map data did not settle at zoom '+zoom);
}
const report=async()=>writeFile(join(options.output,'report.json'),JSON.stringify({browser:options.browser,headed:options.headed==='true',failed,events,
 ...(proxy?proxy.evidence():{}),apiFixtures:false,journey:options.journey??'full',childReads,exploreDiagnostic,finalCamera:camera(),finalSdkCamera:await page.locator('gmp-map-3d').evaluate(e=>({center:{lat:e.center.lat,lng:e.center.lng,altitude:e.center.altitude},cameraPosition:e.cameraPosition?{lat:e.cameraPosition.lat,lng:e.cameraPosition.lng,altitude:e.cameraPosition.altitude}:undefined,range:e.range,heading:e.heading,tilt:e.tilt,steady:window.rockdevNativeGoogleSteady})).catch(()=>null),mapReads,admissions,providerRequests,providerStatuses,providerResponseCounts:[...providerResponseCounts].map(([key,count])=>({...JSON.parse(key),count})),providerFailureCounts:[...providerFailureCounts].map(([key,count])=>({...JSON.parse(key),count})),consoleCodes,zoomMoves,pointerTargets,inspectionCameras,googleDiagnostics,frameTrace:await page.evaluate(()=>({changes:window.rockdevFrameChanges??[],total:window.rockdevFrameChangeCount??0})).catch(()=>null),nativeEvents:await page.evaluate(()=>window.rockdevNativeGoogleEvidence??[]).catch(()=>[]),googleMessages:await page.locator('.google-map-error').allTextContents().catch(()=>[])},null,2)+'\n',{mode:0o600});
async function step(name,action){let passed=false,detail;try{await page.evaluate(phase=>{window.rockdevE2EPhase=phase;},name);detail=await action();passed=true;return detail;}
 finally{events.push({name,passed,detail});await page.screenshot({path:join(options.output,events.length+'-'+name+'.png'),
  mask:[page.locator('#username,#password,#topomare-mfa-code')]}).catch(()=>undefined);await report();}}
const camera=()=>new URL(page.url()).searchParams.get('map')?.split(',').map(value=>Number(Number(value).toFixed(5))||0);
const nativeCamera=map=>map.locator('gmp-map-3d').evaluate(e=>({center:{lat:e.center.lat,lng:e.center.lng,altitude:e.center.altitude},cameraPosition:e.cameraPosition?{lat:e.cameraPosition.lat,lng:e.cameraPosition.lng,altitude:e.cameraPosition.altitude}:undefined,range:e.range,heading:e.heading||0,tilt:e.tilt,box:{width:e.clientWidth,height:e.clientHeight},scrollY:window.scrollY,mapTop:getComputedStyle(document.querySelector('.rockdev-map-workspace')).getPropertyValue('--workspace-map-top')}));
// Terrain tiles can continue streaming after a manual zoom has finished. Gate
// inspection on a stable physical camera, then require actual marker pixels
// and a trusted pointer click below; the SDK's whole-scene steady flag is
// recorded independently and is not a substitute for those checks.
async function stableNativeCamera(map){
 let previous=await nativeCamera(map),unchanged=0;
 for(let attempt=0;attempt<60;attempt++){
  await page.waitForTimeout(500);const current=await nativeCamera(map);
  assert.ok(current.cameraPosition,'SDK did not expose the actual camera position');
  const stable=previous.cameraPosition&&['lat','lng','altitude'].every(key=>Math.abs(current.cameraPosition[key]-previous.cameraPosition[key])<(key==='altitude'?.001:1e-8))&&
   ['range','heading','tilt'].every(key=>Math.abs(current[key]-previous[key])<.001);
  unchanged=stable?unchanged+1:0;if(unchanged>=3)return;
  previous=current;
 }
 throw Error('Physical Google camera did not settle');
}
// Google renders interactive markers in its scene, with zero-sized DOM boxes.
// Locate their actual raster artwork in a screenshot, then send a real pointer
// click. The selected public detail panel proves the visible hit target worked.
async function visibleMarker(place,map){
 const icon=await map.locator('gmp-marker-3d-interactive').evaluateAll((elements,name)=>{
  const marker=elements.find(m=>m.title?.startsWith(name+' · '));
  const image=marker?.querySelector('template')?.content.querySelector('img');
  return image?{src:image.src,width:image.width}:null;
 },place.name);assert.ok(icon);
 await writeFile(join(options.output,'marker-'+place.kind+'.png'),Buffer.from(icon.src.split(',')[1],'base64'),{mode:0o600});
 const template=await sharp(Buffer.from(icon.src.split(',')[1],'base64')).ensureAlpha().raw().toBuffer({resolveWithObject:true});
 const samples=[];
 for(let y=0;y<template.info.height;y+=2)for(let x=0;x<template.info.width;x+=2){
  const k=(y*template.info.width+x)*4;
  if(template.data[k+3]>245)samples.push({x,y,r:template.data[k],g:template.data[k+1],b:template.data[k+2]});
 }
 assert.ok(samples.length>40);
 // Use the icon's dominant solid colour for coarse matching. A single letter
 // edge can be antialiased differently by Google even when the icon is visible.
 const colours=new Map();for(const s of samples){const key=[s.r,s.g,s.b].join(',');const bucket=colours.get(key)??[];bucket.push(s);colours.set(key,bucket);}
 const solid=[...colours.values()].sort((a,b)=>b.length-a.length)[0];
 const anchors=[.25,.5,.75].map(f=>solid[Math.floor((solid.length-1)*f)]);
 let closest;
 for(let attempt=0;attempt<20;attempt++){
  const box=await map.boundingBox();assert.ok(box);
  const screen=await sharp(await map.screenshot()).removeAlpha().raw().toBuffer({resolveWithObject:true});
  const {width,height}=screen.info;let best={score:Infinity};
  for(let y=0;y<height-template.info.height;y++)for(let x=0;x<width-template.info.width;x++){
   if(anchors.every(anchor=>{const a=((y+anchor.y)*width+x+anchor.x)*3;return Math.abs(screen.data[a]-anchor.r)+Math.abs(screen.data[a+1]-anchor.g)+Math.abs(screen.data[a+2]-anchor.b)>75;}))continue;
   let sum=0;
   for(const sample of samples){const k=((y+sample.y)*width+x+sample.x)*3;
    sum+=Math.abs(screen.data[k]-sample.r)+Math.abs(screen.data[k+1]-sample.g)+Math.abs(screen.data[k+2]-sample.b);
    if(sum>Math.min(best.score,25)*samples.length*3)break;
   }
   const score=sum/(samples.length*3);if(score<best.score)best={x,y,score};
  }
  closest=best;if(best.score<25){const current=await map.boundingBox();assert.ok(current);
   return {x:current.x+best.x+icon.width/2,y:current.y+best.y+icon.width/2,score:best.score,boxBefore:box,boxAfter:current};}
  await page.waitForTimeout(700);
 }
 throw Error('No visible Google marker pixels for '+place.kind+'; best match '+JSON.stringify(closest));
}
async function tap(place,map){
 assert.equal(await map.isVisible(),true,'Google map fell back to 2D');
 const target=await visibleMarker(place,map);
 const top=await page.evaluate(({x,y})=>{const e=document.elementFromPoint(x,y);return {tag:e?.tagName,class:e?.className};},target);
 pointerTargets.push({kind:place.kind,target,top});
 await map.locator('gmp-marker-3d-interactive').evaluateAll(elements=>{for(const m of elements)if(!m.rockdevObserved){m.rockdevObserved=true;m.addEventListener('gmp-click',()=>window.rockdevNativeGoogleEvidence.push({type:'marker-gmp-click',title:m.title}));}});
 await map.evaluate(e=>{if(!e.rockdevPointerObserved){e.rockdevPointerObserved=true;e.addEventListener('pointerdown',event=>window.rockdevNativeGoogleEvidence.push({type:'native-pointerdown',isTrusted:event.isTrusted,x:event.clientX,y:event.clientY}));}});
 await page.mouse.move(target.x,target.y);await page.waitForTimeout(250);
 // Pixel discovery can take several terrain frames. Compare the actual
 // pointer action with its immediate camera state, after locating the marker.
 const before=camera(),nativeBefore=await nativeCamera(map);
 await page.mouse.click(target.x,target.y,{delay:120});
 const panel=page.locator('.workspace-detail-panel').filter({has:page.getByRole('heading',{name:place.name,exact:true})});
 await panel.waitFor({state:'visible',timeout:20000});await page.waitForTimeout(700);
 assert.equal(await map.isVisible(),true,'Google map fell back to 2D');
 const nativeAfter=await nativeCamera(map);inspectionCameras.push({kind:place.kind,before,nativeBefore,after:camera(),nativeAfter});
 assert.deepEqual(camera(),before,'Inspection moved the camera');
 assert.ok(nativeBefore.cameraPosition&&nativeAfter.cameraPosition,'SDK did not expose the actual camera position');
 for(const key of ['lat','lng','altitude'])assert.ok(Math.abs(nativeAfter.cameraPosition[key]-nativeBefore.cameraPosition[key])<(key==='altitude'?.001:1e-8),'Inspection moved the actual camera '+key);
 for(const key of ['heading','tilt'])assert.ok(Math.abs(nativeAfter[key]-nativeBefore[key])<.001,'Inspection rotated the actual camera '+key);
 return {panel,target};}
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
  const r=await fetch('/api/v1/rockdev/map-nodes/viewport?'+q,{credentials:'same-origin'});if(!r.ok)throw Error('Public hierarchy unavailable');return (await r.json()).places;
 }));
 const byId=new Map(places.map(p=>[p.placeId,p])),boulder=places.find(p=>p.name==='Bloco dos Amores');assert.ok(boulder);
 const chain=[boulder];while(chain[0].parentPlaceId)chain.unshift(byId.get(chain[0].parentPlaceId));
 assert.deepEqual(chain.map(p=>p.kind),['REGION','AREA','SECTOR','BOULDER']);
 const zooms=chain.map((place,index)=>{const found=[];for(let z=8;z<=22;z++)if(buildMapNodesV1(places,z).some(n=>n.kind==='PLACE'&&n.placeId===place.placeId))found.push(z);
  assert.ok(found.length);return index===3?found[0]:found.at(-1);});
 await page.goto(origin+'/?view=map&map='+[...boulder.location.coordinates,zooms[0],0].join(','),{waitUntil:'domcontentloaded'});
 await mapReady(zooms[0]);
 await page.evaluate(()=>{
  window.rockdevFrameChanges=[];window.rockdevFrameChangeCount=0;let previous;
  const sample=()=>{
   const element=[...document.querySelectorAll('.site-map')].find(e=>e.getBoundingClientRect().width>0&&e.getBoundingClientRect().height>0),box=element?.getBoundingClientRect(),sdk=document.querySelector('gmp-map-3d');
   const current={phase:window.rockdevE2EPhase,scrollY:window.scrollY,box:box?[box.x,box.y,box.width,box.height]:null,
    center:sdk?.center?[sdk.center.lng,sdk.center.lat,sdk.center.altitude]:null,
    eye:sdk?.cameraPosition?[sdk.cameraPosition.lng,sdk.cameraPosition.lat,sdk.cameraPosition.altitude]:null,
    range:sdk?.range,heading:sdk?.heading,tilt:sdk?.tilt};
   if(JSON.stringify(current)!==JSON.stringify(previous)){window.rockdevFrameChangeCount++;if(window.rockdevFrameChanges.length<2048)window.rockdevFrameChanges.push({at:performance.now(),...current});previous=current;}
   requestAnimationFrame(sample);
  };requestAnimationFrame(sample);
 });
 const map=page.getByRole('region',{name:'Google 3D locations map',exact:true});
 await step('enable-real-google-3d',async()=>{
  await page.locator('summary').filter({hasText:'Map & layers'}).first().click();
  const enable=page.getByRole('switch',{name:'Enable Google 3D view',exact:true});assert.equal(await enable.isEnabled(),true);await enable.click();
  await map.locator('gmp-map-3d').waitFor({state:'visible',timeout:30000});
  await map.locator('gmp-map-3d').evaluate(e=>{window.rockdevNativeGoogleEvidence=[];const fly=e.flyCameraTo.bind(e);e.flyCameraTo=options=>{window.rockdevNativeGoogleEvidence.push({type:'fly-camera',options});return fly(options);};for(const type of ['gmp-error','gmp-steadychange','gmp-click'])e.addEventListener(type,event=>{if(type==='gmp-steadychange')window.rockdevNativeGoogleSteady=event.isSteady;if(window.rockdevNativeGoogleEvidence.length<128)window.rockdevNativeGoogleEvidence.push({type,isSteady:event.isSteady,defaultPrevented:event.defaultPrevented,errorType:event.error?.name});});});
  await page.getByText('Loading Google 3D…',{exact:true}).waitFor({state:'hidden',timeout:30000});
  await page.waitForTimeout(5000);assert.equal(admissions.length,1);assert.equal(admissions[0].status,201);assert.deepEqual(consoleCodes,[]);
  googleDiagnostics=await map.locator('gmp-map-3d').evaluate(async e=>{
    const lib=await window.google.maps.importLibrary('maps3d');
    const probe=document.createElement('canvas').getContext('webgl2'),info=probe?.getExtension('WEBGL_debug_renderer_info');
    return {renderer:probe&&info?probe.getParameter(info.UNMASKED_RENDERER_WEBGL):null,gestureHandling:e.gestureHandling,gestureEnum:lib.GestureHandling,mode:e.mode,
      children:[...(e.shadowRoot?.querySelectorAll('*')??[])].slice(0,80).map(n=>{
        const r=n.getBoundingClientRect();return {tag:n.tagName,role:n.getAttribute('role'),pointerEvents:getComputedStyle(n).pointerEvents,
          box:{x:r.x,y:r.y,width:r.width,height:r.height}};
      })};
  });
  assert.ok(providerRequests.length);assert.equal(await enable.isChecked(),true);return {realGoogleSdk:true,admissionCount:admissions.length,providerRequestCount:providerRequests.length};
 });
 for(const index of (options.journey==='explore'?[]:[0,1,2,3,2,1,0]))await step('manual-3d-'+chain[index].kind.toLowerCase()+'-'+events.length,async()=>{
  while(Math.abs(camera()[2]-zooms[index])>.05){const before=camera(),direction=before[2]<zooms[index]?'in':'out';
   await map.getByRole('button',{name:'Zoom '+direction,exact:true}).click();
   await page.waitForFunction(({zoom,direction})=>{const current=Number(new URL(location.href).searchParams.get('map')?.split(',')[2]);
    return direction==='in'?current>=zoom+.9:current<=zoom-.9;},{zoom:before[2],direction});
   await stableNativeCamera(map);
   const after=camera();zoomMoves.push({before,after});assert.ok(Math.abs(after[0]-before[0])<.000001&&Math.abs(after[1]-before[1])<.000001,'Settled manual zoom moved the center');
  }
  const place=chain[index];
  await page.waitForFunction(name=>[...document.querySelectorAll('gmp-marker-3d-interactive')].some(m=>m.title?.startsWith(name+' · ')),place.name,{timeout:20000});
  const before=camera();const {target}=await tap(place,map);
  const nodes=await map.locator('gmp-marker-3d-interactive').evaluateAll(elements=>elements.map(m=>({title:m.title,position:{lat:m.position.lat,lng:m.position.lng}})));
  return {kind:place.kind,zoom:camera()[2],nodes,before,visibleAndTappable:true,inspectionPreservedCamera:true,pixelMatch:target};
 });
 await step('explore-one-level-in-google-3d',async()=>{
  const {panel}=await tap(chain[0],map),before=camera();
  await panel.getByRole('button',{name:'Explore children',exact:true}).click();await page.waitForTimeout(500);
  exploreDiagnostic={before,after:camera(),native:await nativeCamera(map),props:await page.locator('.google-place-map').evaluate(e=>{let f=e[Object.keys(e).find(k=>k.startsWith('__reactFiber'))];for(let i=0;f&&i<16;i++,f=f.return){const p=f.memoizedProps;if(p?.exploreNode)return {active:p.active,revision:p.exploreNode.revision,node:p.exploreNode.node};}return null;})};
  await page.waitForFunction(z=>Number(new URL(location.href).searchParams.get('map')?.split(',')[2])>z,before[2]);
  await page.waitForFunction(()=>window.rockdevNativeGoogleSteady===true,undefined,{timeout:30000});
  await page.waitForFunction(name=>[...document.querySelectorAll('gmp-marker-3d-interactive')].some(m=>m.title?.startsWith(name+' · ')),chain[1].name);
  const {target}=await tap(chain[1],map);return {revealed:'AREA',zoom:camera()[2],visibleAndTappable:true,pixelMatch:target};
 });
 await step('reuse-google-instance-on-view-switches',async()=>{
  if(!await page.getByRole('switch',{name:'Enable Google 3D view',exact:true}).isVisible())await page.locator('summary').filter({hasText:'Map & layers'}).first().click();
  const enable=page.getByRole('switch',{name:'Enable Google 3D view',exact:true});await enable.click();await page.waitForTimeout(300);await enable.click();
  await map.waitFor({state:'visible'});assert.equal(admissions.length,1);return {admissionCount:admissions.length};
 });
}catch(error){failed=true;events.push({name:'fatal',passed:false,kind:error.name,message:String(error.message).slice(0,600),consoleCodes});}
finally{await report();await context.close();if(proxy)await proxy.close();await rm(profile,{recursive:true,force:true});}
console.log(JSON.stringify({failed,events:events.map(({name,passed})=>({name,passed})),consoleCodes}));if(failed)process.exitCode=1;

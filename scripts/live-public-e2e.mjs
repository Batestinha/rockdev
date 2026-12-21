#!/usr/bin/env node
// Live public-stack browser gate. No local server, intercepted response, or saved session.
import {createHmac,createHash} from 'node:crypto';
import {constants} from 'node:fs';
import {mkdir,open,rm,stat,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {chromium,firefox} from 'playwright-core';
import sharp from 'sharp';

const roles=['viewer','contributor_a','contributor_b','admin'];
const origin='https://rockdev.topomare.de';
const issuer='https://auth.topomare.de/realms/topomare';
const covered=[
  {name:'lneg-50k',lon:-7.353080305612023,lat:39.662134616500055,zoom:13},
  {name:'lneg-200k',lon:-8.12,lat:41.6,zoom:12},
  {name:'lneg-1m',lon:-25.7,lat:37.75,zoom:10},
  {name:'transparent-gap',lon:-20,lat:45,zoom:10},
  {name:'mainland',lon:-9.14,lat:38.72,zoom:13},
  {name:'published-lidar',lon:-8.881412531164539,lat:38.49675044980452,zoom:13},
  {name:'published-visual',lon:-6.586041609068433,lat:41.96078692138131,zoom:13},
];
const arguments_=process.argv.slice(2),options={};
if(arguments_.length%2)throw Error('Every option requires a value');
for(let i=0;i<arguments_.length;i+=2){
  const name=arguments_[i],value=arguments_[i+1];
  if(!/^--(?:browser|credentials|output|role|mobile)$/u.test(name)||!value||options[name.slice(2)])
    throw Error('Unknown, duplicate, or empty browser option');
  options[name.slice(2)]=value;
}
if(!['chromium','firefox'].includes(options.browser)||!options.credentials||!options.output||
  (options.role&&!roles.includes(options.role))||
  (options.mobile&&!['true','false'].includes(options.mobile))||
  ![options.credentials,options.output].every(path=>path.startsWith('/')&&resolve(path)===path))
  throw Error('Usage: live-public-e2e.mjs --browser chromium|firefox --credentials PRIVATE_DIR --output NEW_PRIVATE_DIR [--role ROLE] [--mobile true]');
process.umask(0o077);
const root=options.output;
if(await stat(root).then(()=>true,()=>false))throw Error('Evidence directory must be new');
await mkdir(root,{mode:0o700});

async function privateCredential(role){
  const handle=await open(join(options.credentials,`${role}.json`),constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const s=await handle.stat();
    if(!s.isFile()||s.nlink!==1||(s.mode&0o077)!==0||s.uid!==process.geteuid()||s.size>4096)
      throw Error('Browser credential file is not private');
    const value=JSON.parse(await handle.readFile('utf8'));
    if(typeof value.username!=='string'||typeof value.password!=='string'||
      typeof value.totpSeed!=='string'||value.issuer!==issuer)throw Error('Browser credential is invalid');
    return value;
  }finally{await handle.close();}
}
function base32Decode(value){
  const alphabet='ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';let bits=0,acc=0;const bytes=[];
  for(const char of value.replace(/=+$/u,'').toUpperCase()){
    const digit=alphabet.indexOf(char);if(digit<0)throw Error('TOTP seed is invalid');
    acc=(acc<<5)|digit;bits+=5;if(bits>=8){bytes.push((acc>>>(bits-=8))&255);acc&=(1<<bits)-1;}
  }
  return Buffer.from(bytes);
}
function totp(seed){
  const count=Buffer.alloc(8);count.writeBigUInt64BE(BigInt(Math.floor(Date.now()/30000)));
  const digest=createHmac('sha1',base32Decode(seed)).update(count).digest();
  const offset=digest.at(-1)&15;
  return String((digest.readUInt32BE(offset)&0x7fffffff)%1_000_000).padStart(6,'0');
}
function sanitize(url){try{const parsed=new URL(url,origin);return `${parsed.origin}${parsed.pathname}`;}catch{return 'invalid-url';}}
function sha256(bytes){return createHash('sha256').update(bytes).digest('hex');}
function xyz(point){const n=2**point.zoom;return {z:point.zoom,x:Math.floor((point.lon+180)/360*n),
  y:Math.floor((1-Math.log(Math.tan(point.lat*Math.PI/180)+1/Math.cos(point.lat*Math.PI/180))/Math.PI)/2*n)};}
async function changedCanvasPixels(before,after){
  const first=await sharp(before).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  const second=await sharp(after).ensureAlpha().raw().toBuffer({resolveWithObject:true});
  if(first.info.width!==second.info.width||first.info.height!==second.info.height)throw Error('Map canvas size changed');
  let changed=0;
  for(let offset=0;offset<first.data.length;offset+=4){
    const delta=Math.abs(first.data[offset]-second.data[offset])+
      Math.abs(first.data[offset+1]-second.data[offset+1])+
      Math.abs(first.data[offset+2]-second.data[offset+2]);
    if(delta>48)changed++;
  }
  return changed;
}
async function exposedMapPoint(canvas,pan){
  return canvas.evaluate((element,drag)=>{
    const box=element.getBoundingClientRect();
    for(const dy of [.1,.25,.5,.75])for(const dx of [.75,.5,.25]){
      const x=box.x+box.width*dx,y=box.y+box.height*dy;
      if(document.elementFromPoint(x,y)===element&&
        (!drag||document.elementFromPoint(x+drag.x,y+drag.y)===element))return {x,y};
    }
    return null;
  },pan);
}

async function run(role,mobile){
  const credential=await privateCredential(role);
  const variant=`${options.browser}-${role}${mobile?'-mobile':''}`;
  const evidence=join(root,variant),profile=join(root,`.profile-${variant}`);
  await mkdir(evidence,{mode:0o700});
  const browserType=options.browser==='firefox'?firefox:chromium;
  const context=await browserType.launchPersistentContext(profile,{headless:true,
    ...(options.browser==='chromium'?{executablePath:'/usr/bin/chromium-browser',args:['--no-sandbox','--disable-dev-shm-usage']}:{}),
    ...(mobile?{viewport:{width:390,height:844},deviceScaleFactor:2,isMobile:options.browser==='chromium',hasTouch:true}:{}),
    acceptDownloads:false});
  const page=context.pages()[0]??await context.newPage();
  const events=[],requests=[],browserErrors=[],consoleDiagnostics=[],requestCancellations=[],gateFailures=[],expectedDenials=[];
  const geologyTileStatuses=[];
  let rasterCatalog;
  let authenticated=false,stage='open',loginSubmittedUsernameMatched=null;
  const started=new WeakMap();
  page.on('pageerror',error=>{if(authenticated)browserErrors.push({kind:'pageerror',message:error.name});});
  page.on('console',message=>{if(authenticated&&message.type()==='error')consoleDiagnostics.push({kind:'console',
    message:message.text().replace(/https?:\/\/\S+/gu,value=>sanitize(value)).slice(0,180)});});
  page.on('request',request=>{if(authenticated&&new URL(request.url()).origin===origin)
    started.set(request,performance.now());});
  page.on('request',request=>{
    if(stage==='mfa-select'&&request.method()==='POST'&&request.url().includes('/login-actions/authenticate')){
      const submitted=new URLSearchParams(request.postData()??'');
      loginSubmittedUsernameMatched=submitted.get('username')===credential.username;
    }
  });
  page.on('requestfinished',request=>{const began=started.get(request);if(began!==undefined)
    requests.push({method:request.method(),url:sanitize(request.url()),status:request.response().then(r=>r?.status(),()=>null),
      durationMs:Math.round(performance.now()-began)});});
  page.on('requestfailed',request=>{if(authenticated){
    const reason=request.failure()?.errorText??'unknown';
    const item={url:sanitize(request.url()),reason};
    if(/(?:ERR_ABORTED|NS_BINDING_ABORTED|cancelled)/iu.test(reason))requestCancellations.push(item);
    else browserErrors.push({kind:'requestfailed',...item});
  }});
  page.on('response',response=>{if(authenticated&&response.url().includes('/api/v5/rockdev/geology/tiles/'))
    geologyTileStatuses.push(response.status());});
  async function step(name,action){
    const start=performance.now();let passed=false,detail;
    try{detail=await action();passed=true;return detail;}
    finally{
      const file=`${String(events.length+1).padStart(3,'0')}-${name.replace(/[^a-z0-9-]/gu,'-')}.png`;
      await page.screenshot({path:join(evidence,file),fullPage:false}).catch(()=>undefined);
      events.push({name,passed,durationMs:Math.round(performance.now()-start),url:sanitize(page.url()),screenshot:file,
        ...(detail===undefined?{}:{detail})});
    }
  }
  async function openDetail(label){
    const summary=page.locator('summary').filter({hasText:label}).first();
    await summary.waitFor({state:'visible',timeout:30000});
    if(!await summary.evaluate(element=>element.parentElement?.open===true))await summary.click();
  }
  try{
    await page.goto(origin,{waitUntil:'domcontentloaded',timeout:30000});
    stage='login-link';
    await page.locator('a[href*="/platform-api/v1/auth/login"]').first().click({timeout:30000});
    stage='credentials';
    await page.locator('#username').fill(credential.username,{timeout:30000});
    await page.locator('#password').fill(credential.password);
    stage='mfa-select';
    await page.locator('#kc-login').click();
    await page.locator('#topomare-mfa-select-form').waitFor({state:'visible',timeout:30000});
    await page.locator('input[name="method"][value="totp"]').check();
    await page.locator('#topomare-mfa-continue').click();
    stage='mfa-code';
    await page.locator('#topomare-mfa-code-form').waitFor({state:'visible',timeout:30000});
    await page.locator('#topomare-mfa-code').fill(totp(credential.totpSeed));
    await page.locator('#topomare-mfa-verify').click();
    stage='return-to-rockdev';
    await page.waitForURL(url=>url.origin===origin,{timeout:45000});
    await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:45000});
    authenticated=true;
    stage='journeys';
    await step('authenticated-map',async()=>({title:await page.title(),text:(await page.locator('body').innerText()).slice(0,180)}));
    await step('browse',async()=>{
      await page.getByRole('tab',{name:'Browse'}).click();
      await page.locator('main[aria-label="Browse places, photos, problems and candidates"]').waitFor({timeout:20000});
      return {visible:await page.locator('main[aria-label="Browse places, photos, problems and candidates"]').isVisible()};
    });
    await step('map',async()=>{
      await page.getByRole('tab',{name:'Map'}).click();
      await openDetail('Map & layers');
      await openDetail('Imagery & geology');
      await page.locator('[aria-label="Map layers"]').waitFor({timeout:20000});
      return {layers:await page.locator('.raster-layer-row').count()};
    });
    await step('navigation-removed-trails-retained',async()=>{
      await page.goto(`${origin}/?view=map&map=-9.087,38.443,14,0`,{waitUntil:'domcontentloaded'});
      const canvas=page.locator('.site-map .maplibregl-canvas').first();
      await canvas.waitFor({state:'visible',timeout:45000});
      await openDetail('Map & layers');
      const trails=page.getByRole('switch',{name:'Show OSM trails',exact:true});
      await trails.waitFor({state:'visible',timeout:30000});
      await trails.scrollIntoViewIfNeeded();
      if(!await trails.isEnabled())throw Error('OSM trails control is unavailable');
      const search=page.getByRole('textbox',{name:'Search Rockdev places, towns, beaches and points of interest'});
      if(!await search.isVisible()||!await page.locator('.maplibregl-ctrl-zoom-in').first().isVisible())
        throw Error('Map search or zoom control is missing');
      const legendText=await page.locator('.rockdev-map-legend').innerText();
      await page.locator('.rockdev-map-legend > summary').click();
      const point=await exposedMapPoint(canvas);
      if(!point)throw Error('Map canvas has no exposed interaction point');
      await page.mouse.click(point.x,point.y,{button:'right'});
      const menu=page.getByRole('menu',{name:'Actions at map coordinates'});
      await menu.waitFor({state:'visible',timeout:10000});
      const retired=/\bNavigate\b|Set navigation start|Stop navigation|Navigation route|Routing unavailable/u;
      if(retired.test(await menu.innerText())||retired.test(legendText))
        throw Error('Retired route action or status is visible');
      await page.keyboard.press('Escape');
      return {trailControl:true,search:true,zoom:true,contextMenuWithoutRouting:true};
    });
    await step('raster-catalog',async()=>{
      const result=await page.evaluate(async(points)=>{
        const read=async path=>{const r=await fetch(`/api${path}`,{credentials:'same-origin',cache:'no-store'});
          return {status:r.status,body:await r.json().catch(()=>null)};};
        const catalogs=[];
        for(const point of points){const p=new URLSearchParams({west:String(point.lon-.15),east:String(point.lon+.15),
          south:String(point.lat-.15),north:String(point.lat+.15)});
          catalogs.push({point:point.name,...await read(`/v4/rockdev/map-layers?${p}`)});}
        return {map:await read('/v4/rockdev/map-catalog'),catalogs};
      },covered);
      rasterCatalog=result;
      const report={mapStatus:result.map.status,
        mapSources:result.map.body?.sources?.map(s=>({id:s.sourceId,kind:s.kind,role:s.role}))??[],
        catalogs:result.catalogs.map(c=>({point:c.point,status:c.status,
          layers:c.body?.layers?.map(l=>({id:l.id,title:l.title,availability:l.availability,
            revision:l.revision,tiles:typeof l.tiles==='string'?sanitize(l.tiles):null,
            attribution:l.provider?.attribution??null}))??[]}))};
      await writeFile(join(evidence,'raster-catalog.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
      if(result.map.status!==200||result.catalogs.some(c=>c.status!==200))throw Error('Raster catalog request failed');
      return report;
    });
    await step('raster-pixels',async()=>{
      const probes=await page.evaluate(async({points,catalog})=>{
        const xyz=point=>{const n=2**point.zoom;return {z:point.zoom,
          x:Math.floor((point.lon+180)/360*n),
          y:Math.floor((1-Math.log(Math.tan(point.lat*Math.PI/180)+1/Math.cos(point.lat*Math.PI/180))/Math.PI)/2*n)};};
        const read=async(template,point)=>{
          const {z,x,y}=xyz(point),url=template.replaceAll('{z}',String(z)).replaceAll('{x}',String(x)).replaceAll('{y}',String(y));
          if(new URL(url,location.origin).origin!==location.origin)return {status:null,error:'external-tile-url'};
          try{
            const response=await fetch(url,{credentials:'same-origin',cache:'no-store',signal:AbortSignal.timeout(15000)});
            const bytes=await response.blob();
            if(!response.ok||!bytes.type.startsWith('image/'))return {status:response.status,bytes:bytes.size,contentType:bytes.type};
            const bitmap=await createImageBitmap(bytes),canvas=document.createElement('canvas');
            canvas.width=bitmap.width;canvas.height=bitmap.height;
            const context=canvas.getContext('2d',{willReadFrequently:true});
            context.drawImage(bitmap,0,0);
            const data=context.getImageData(0,0,canvas.width,canvas.height).data;
            let opaque=0,partial=0;
            for(let i=3;i<data.length;i+=4){if(data[i]===255)opaque++;else if(data[i]>0)partial++;}
            const center=((Math.floor(canvas.height/2)*canvas.width)+Math.floor(canvas.width/2))*4;
            const centerRgba=Array.from(data.slice(center,center+4));bitmap.close();
            return {status:response.status,bytes:bytes.size,contentType:bytes.type,width:canvas.width,
              height:canvas.height,opaquePixels:opaque,partialPixels:partial,centerRgba};
          }catch(error){return {status:null,error:error?.name??'tile-read-failed'};}
        };
        const output=[];
        for(const [index,point] of points.entries()){
        const layers=catalog.catalogs[index]?.body?.layers??[];
        for(const layer of layers){
            if(point.name==='transparent-gap'&&layer.id!=='lneg-geological-sheets')continue;
            if(layer.availability==='UNAVAILABLE'&&layer.id!=='lneg-geological-sheets')continue;
            output.push({point:point.name,layer:layer.id,availability:layer.availability,
              ...await read(layer.tiles,point)});
          }
          const orto=catalog.map.body?.sources?.find(source=>source.sourceId==='ortofotos');
          if(orto?.urlTemplate)output.push({point:point.name,layer:'ortofotos',availability:'BASEMAP',
            ...await read(orto.urlTemplate,point)});
        }
        return output;
      },{points:covered,catalog:rasterCatalog});
      await writeFile(join(evidence,'raster-pixels.json'),JSON.stringify(probes,null,2)+'\n',{mode:0o600});
      for(const probe of probes){
        if(probe.layer==='lneg-geological-sheets'&&probe.point.startsWith('lneg-')&&
          (probe.status!==200||probe.contentType!=='image/png'||
            (!probe.opaquePixels&&!probe.partialPixels)))
          gateFailures.push(`LNEG has no decoded PNG pixels at ${probe.point}`);
        if(probe.layer==='lneg-geological-sheets'&&probe.point==='transparent-gap'&&
          (probe.status!==200||probe.contentType!=='image/png'||
            probe.opaquePixels>0||probe.partialPixels>0))
          gateFailures.push('LNEG gap returned an error or painted pixels');
        if(probe.layer==='ortofotos'&&probe.point==='mainland'&&
          (!probe.opaquePixels&&!probe.partialPixels))
          gateFailures.push('Ortofotos has no decoded pixels at mainland sample');
        if(probe.point==='mainland'&&probe.availability==='PUBLISHING')
          gateFailures.push(`${probe.layer} is still publishing at mainland sample`);
        if(probe.availability==='READY'&&probe.point!=='transparent-gap'&&
          (!probe.opaquePixels&&!probe.partialPixels))
          gateFailures.push(`${probe.layer} advertises READY but has no pixels at ${probe.point}`);
      }
      return {probes:probes.length,defects:gateFailures};
    });
    if(role==='viewer')for(const point of covered.filter(item=>item.name.startsWith('lneg-'))){
      const layer=rasterCatalog.catalogs.find(item=>item.point===point.name)?.body?.layers
        ?.find(item=>item.id==='lneg-geological-sheets');
      if(layer?.availability!=='READY'){
        gateFailures.push(`LNEG is not READY at ${point.name}`);
        continue;
      }
      await step(`render-${point.name}-pan-zoom`,async()=>{
        await page.evaluate(()=>{
          const key='rockdev-map-layers-v1',states=JSON.parse(localStorage.getItem(key)??'[]');
          if(Array.isArray(states))localStorage.setItem(key,JSON.stringify(states.map(state=>
            state?.id==='lneg-geological-sheets'?{...state,visible:false}:state)));
        });
        await page.goto(`${origin}/?view=map&map=${point.lon},${point.lat},${point.zoom},0`,
          {waitUntil:'domcontentloaded',timeout:30000});
        await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:30000});
        const canvas=page.locator('.site-map .maplibregl-canvas').first();
        await canvas.waitFor({state:'visible',timeout:30000});
        await openDetail('Map & layers');
        await openDetail('Imagery & geology');
        const row=page.locator('.raster-layer-row').filter({hasText:'LNEG · Cartas geológicas'}).first();
        await row.waitFor({state:'visible',timeout:30000});
        await page.waitForFunction(()=>{
          const row=[...document.querySelectorAll('.raster-layer-row')].find(item=>item.textContent?.includes('LNEG · Cartas geológicas'));
          return row&&!row.textContent?.includes('No published data in this view');
        },null,{timeout:30000});
        const toggle=row.getByRole('switch',{name:'Show LNEG · Cartas geológicas'});
        if(await toggle.getAttribute('aria-checked')==='true')await toggle.click();
        await page.waitForTimeout(900);
        const before=await canvas.screenshot({path:join(evidence,`render-${point.name}-before.png`)});
        const tileStart=geologyTileStatuses.length;
        await toggle.click();
        let changedPixels=0;
        for(let attempt=0;attempt<20&&changedPixels<2000;attempt++){
          await page.waitForTimeout(500);
          const after=await canvas.screenshot({path:join(evidence,`render-${point.name}-after.png`)});
          changedPixels=await changedCanvasPixels(before,after);
        }
        const attribution=await page.locator('.map-edge-attribution').innerText();
        if(changedPixels<2000||!attribution.includes('LNEG'))throw Error('LNEG did not visibly render with attribution');
        if(mobile)await page.locator('summary').filter({hasText:'Map & layers'}).first().click();
        const oldCamera=new URL(page.url()).searchParams.get('map')?.split(',').map(Number);
        if(!oldCamera||oldCamera.length!==4)throw Error('Map camera did not persist in URL');
        await page.locator('.site-map .maplibregl-ctrl-zoom-in').first().click();
        await page.waitForFunction(oldZoom=>{
          const zoom=Number(new URL(location.href).searchParams.get('map')?.split(',')[2]);
          return Number.isFinite(zoom)&&zoom>oldZoom+.5;
        },oldCamera[2],{timeout:12000});
        const pan={x:-120,y:mobile?0:65};
        const from=await exposedMapPoint(canvas,pan);
        if(!from)throw Error('Map canvas has no exposed pan gesture');
        await page.mouse.move(from.x,from.y);await page.mouse.down();
        await page.mouse.move(from.x+pan.x,from.y+pan.y,{steps:12});await page.mouse.up();
        // A 120px pan at zoom 14 spans about 0.005 degrees; allow animation
        // and camera rounding while still requiring a material map move.
        await page.waitForFunction(oldLon=>{
          const lon=Number(new URL(location.href).searchParams.get('map')?.split(',')[0]);
          return Number.isFinite(lon)&&Math.abs(lon-oldLon)>.001;
        },oldCamera[0],{timeout:12000});
        const camera=new URL(page.url()).searchParams.get('map');
        return {changedPixels,attribution,geologyTileStatuses:geologyTileStatuses.slice(tileStart),camera};
      });
    }
    if(role==='viewer')for(const layerId of [
      'discovery-elevation','discovery-slope','discovery-hillshade','lidar-source-coverage','ortofotos']){
      const sampleName=layerId==='ortofotos'?'mainland':'published-lidar';
      const point=covered.find(item=>item.name===sampleName);
      const catalog=rasterCatalog.catalogs.find(item=>item.point===sampleName);
      const layer=layerId==='ortofotos'?{title:'DGT orthophotos',availability:'READY'}:
        catalog?.body?.layers?.find(item=>item.id===layerId);
      if(!point||layer?.availability!=='READY'){
        gateFailures.push(`${layerId} has no ready ${sampleName} sample`);
        continue;
      }
      await step(`render-${layerId}`,async()=>{
        await page.evaluate(()=>{
          const key='rockdev-map-layers-v1',states=JSON.parse(localStorage.getItem(key)??'[]');
          if(Array.isArray(states))localStorage.setItem(key,JSON.stringify(states.map(state=>({...state,visible:false}))));
        });
        await page.goto(`${origin}/?view=map&map=${point.lon},${point.lat},${point.zoom},0`,
          {waitUntil:'domcontentloaded',timeout:30000});
        await page.getByRole('navigation',{name:'Views'}).waitFor({timeout:30000});
        const canvas=page.locator('.site-map .maplibregl-canvas').first();
        await canvas.waitFor({state:'visible',timeout:30000});
        await openDetail('Map & layers');
        await openDetail('Imagery & geology');
        const row=page.locator('.raster-layer-row').filter({hasText:layer.title}).first();
        await row.waitFor({state:'visible',timeout:12000}).catch(async()=>{
          const diagnostic=await page.evaluate(()=>({map:new URL(location.href).searchParams.get('map'),
            details:[...document.querySelectorAll('details')].filter(item=>item.querySelector('summary')?.textContent?.includes('Map & layers')||
              item.querySelector('summary')?.textContent?.includes('Raster maps')).map(item=>({summary:item.querySelector('summary')?.textContent,open:item.open})),
            rows:[...document.querySelectorAll('.raster-layer-row')].map(item=>({text:item.textContent?.slice(0,100),
              visible:item.getBoundingClientRect().width>0}))}));
          await writeFile(join(evidence,`render-${layerId}-diagnostic.json`),JSON.stringify(diagnostic,null,2)+'\n',{mode:0o600});
          throw Error(`${layerId} row did not become visible`);
        });
        if(await row.getByRole('status').count())throw Error(`${layerId} is unavailable in the live viewport`);
        const toggle=row.getByRole('switch',{name:`Show ${layer.title}`});
        if(await toggle.getAttribute('aria-checked')==='true')await toggle.click();
        await page.waitForTimeout(900);
        const before=await canvas.screenshot({path:join(evidence,`render-${layerId}-before.png`)});
        await toggle.click();
        await page.waitForTimeout(1000);
        const after=await canvas.screenshot({path:join(evidence,`render-${layerId}-after.png`)});
        const changedPixels=await changedCanvasPixels(before,after);
        const attribution=await page.locator('.map-edge-attribution').innerText();
        if(changedPixels<200||!attribution.trim())throw Error(`${layerId} did not visibly render with attribution`);
        return {point:sampleName,changedPixels,attribution};
      });
    }
    await step('notifications',async()=>{
      await page.getByRole('button',{name:/^Notifications, \d+ unread$/u}).click();
      await page.getByText('Notifications',{exact:true}).last().waitFor({timeout:10000});
      const open=await page.locator('[data-ui=drawer]').isVisible();
      await page.locator('[data-ui=drawer-close]').click();
      return {open};
    });
    await step('role-capabilities',async()=>{
      const propose=await page.locator('.workspace-task-rail').getByRole('button',{name:/^(Add|Add boulder)$/}).count();
      const admin=await page.getByRole('button',{name:'Administration',exact:true}).count();
      if(role==='viewer'){
        if(propose!==0||admin!==0)throw Error('Viewer received write controls');
        const status=await page.evaluate(async()=>{
          const response=await fetch('/api/v5/rockdev/detector/acquisition',{credentials:'same-origin',cache:'no-store'});
          return response.status;
        });
        expectedDenials.push({method:'GET',url:`${origin}/api/v5/rockdev/detector/acquisition`,status:403});
        if(status!==403)throw Error(`Viewer administration request returned ${status}`);
        return {propose,admin,adminReadStatus:status};
      }
      if(propose!==1)throw Error('Contributor is missing Add');
      if(role==='admin'){
        if(admin!==1)throw Error('Admin is missing Administration');
        await page.getByRole('button',{name:'Administration',exact:true}).click();
        await page.getByText('Source acquisition',{exact:true}).waitFor({timeout:15000});
      }else if(admin!==0)throw Error('Contributor received Administration');
      return {propose,admin};
    });
    if(role==='viewer')await step('retired-route-rejection',async()=>{
      const result=await page.evaluate(async()=>{
        const read=await fetch('/api/v7/rockdev/offline/workspace',{credentials:'same-origin',cache:'no-store'});
        const mutation=await fetch('/api/v7/rockdev/offline/batches',{method:'POST',credentials:'same-origin',
          headers:{'content-type':'application/json'},body:'{}'});
        return {read:{status:read.status,body:await read.json()},
          mutation:{status:mutation.status,body:await mutation.json()}};
      });
      await writeFile(join(evidence,'retired-route.json'),JSON.stringify(result,null,2)+'\n',{mode:0o600});
      expectedDenials.push({method:'GET',url:`${origin}/api/v7/rockdev/offline/workspace`,status:result.read.status},
        {method:'POST',url:`${origin}/api/v7/rockdev/offline/batches`,status:410});
      if(![410,426].includes(result.read.status)||result.read.body?.minimumWorkspaceVersion!==11||
        !['protocol_retired','upgrade_required'].includes(result.read.body?.error)||
        result.mutation.status!==410||result.mutation.body?.error!=='protocol_retired')
        throw Error('Retired workspace routes accepted an old client');
      return result;
    });
    if(mobile)await step('mobile-layout',async()=>{
      const layout=await page.evaluate(()=>({width:innerWidth,
        documentWidth:document.documentElement.scrollWidth,mapVisible:!!document.querySelector('.maplibregl-canvas')}));
      if(layout.documentWidth>layout.width+2||!layout.mapVisible)throw Error('Mobile map layout failed');
      return layout;
    });
  }catch(error){
    const message=String(error?.message??error)
      .replaceAll(credential.username,'[redacted]')
      .replaceAll(credential.password,'[redacted]')
      .replaceAll(credential.totpSeed,'[redacted]')
      .replace(/https?:\/\/[^\s'"`]+/gu,value=>sanitize(value))
      .slice(0,400);
    events.push({name:'fatal',passed:false,stage,kind:error?.name??'Error',message,url:sanitize(page.url()),
    loginSubmittedUsernameMatched,
    visibleForms:await page.evaluate(()=>[...document.querySelectorAll('form')].map(f=>f.id)).catch(()=>[]),
    errorBanner:await page.locator('.alert-error,.pf-c-alert__title,[role="alert"],#input-error,.kc-feedback-text,#kc-error-message').allTextContents().then(a=>a.map(s=>s.slice(0,120)),()=>[])});
    await page.screenshot({path:join(evidence,'fatal.png'),
      mask:page.locator('#username,#password,#topomare-mfa-code,input[type="password"]')}).catch(()=>undefined);
  }finally{
    const resolved=await Promise.all(requests.map(async item=>({...item,status:await item.status})));
    const routeGraphRequests=resolved.filter(item=>/(?:national-routing|trail-routing|\/routing\/)/u.test(item.url));
    const durations=resolved.filter(r=>r.url.includes('/api/v')&&r.method==='GET').map(r=>r.durationMs).sort((a,b)=>a-b);
    const p95=durations.length?durations[Math.ceil(durations.length*.95)-1]:null;
    const report={variant,authenticated,events,requests:resolved,routeGraphRequests,browserErrors,consoleDiagnostics,requestCancellations,gateFailures,expectedDenials,p95ReadMs:p95,
      maxReadMs:durations.at(-1)??null,failed:events.some(e=>!e.passed)||browserErrors.length>0||
      gateFailures.length>0||routeGraphRequests.length>0||p95===null||p95>=5000||durations.some(ms=>ms>=30000)||
      resolved.some(r=>r.status>=400&&r.url.startsWith(`${origin}/api/`)&&
        !expectedDenials.some(denial=>denial.method===r.method&&denial.url===r.url&&denial.status===r.status))};
    await writeFile(join(evidence,'trace.json'),JSON.stringify(report,null,2)+'\n',{mode:0o600});
    await context.close();await rm(profile,{recursive:true,force:true});
    return {variant,authenticated,failed:report.failed,p95ReadMs:p95,evidence};
  }
}
const summary=[];
for(const role of options.role?[options.role]:roles)summary.push(await run(role,options.mobile==='true'));
await writeFile(join(root,'summary.json'),JSON.stringify(summary,null,2)+'\n',{mode:0o600});
console.log(JSON.stringify(summary));
if(summary.some(item=>item.failed))process.exitCode=1;

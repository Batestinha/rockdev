// Synthetic accounts and services only. Run with: node --import tsx scripts/tests/proposals-rocks-browser.mjs
import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {mkdtemp,readFile,rm,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import path from 'node:path';
import {build} from 'vite';
import {chromium,firefox} from 'playwright-core';
import sharp from 'sharp';
import {photoBrowserFixture} from '../../apps/rockdev-web/test/offline-photo-browser-fixture.ts';
import {bootstrap,catalog,places,zeroStatus,learningEvidence,coverage,coverageStatus,reviewedPlace} from './workspace-discovery-fixtures.mjs';
import {emptyScanCoverage,rasterMapLayers} from './map-layer-fixture.ts';
import {photoTopoFixture} from './photo-topo-browser-fixture.mjs';
import {RockTypeService} from '../../services/api/src/rockdev/rock-type-service.ts';
import {OfflineLnegRegionSchema,MapLayerCatalogSchema,canonicalJson,buildMapNodesV1,DEFAULT_ROCK_TYPE_SELECTION,DEFAULT_CONTAINER_BOUNDARY_COLORS} from '@topomare/rockdev-contracts';

const repository=path.resolve(import.meta.dirname,'../..'),directory=process.env.ROCKDEV_BROWSER_BUILD_DIRECTORY??await mkdtemp(path.join(tmpdir(),'rockdev-proposals-rocks-'));
const evidence=process.env.ROCKDEV_BROWSER_EVIDENCE;
const photosOnly=process.env.ROCKDEV_BROWSER_PHOTOS_ONLY==='1';
if(evidence)await mkdir(evidence,{recursive:true});
const fixture=photoBrowserFixture();
fixture.snapshot.workspace.mapCatalog=catalog;
const {snapshot:_binding,...state}=fixture.snapshot.workspace;
fixture.snapshot.workspace.snapshot.stateSha256=createHash('sha256').update(canonicalJson(state)).digest('hex');
const geometry={type:'Polygon',coordinates:[[[-9.3,38.2],[-8.9,38.2],[-8.9,38.7],[-9.3,38.7],[-9.3,38.2]]]};
const sintraGeometry={type:'Polygon',coordinates:[[[-9.5,38.73],[-9.35,38.73],[-9.35,38.84],[-9.5,38.84],[-9.5,38.73]]]};
const features=[
  {unit:{collectionId:'CGP1M',featureId:'coarse',scale:1000000,name:'Granito',lithology:'granite',age:null},geometry},
  {unit:{collectionId:'CGP50k',featureId:'fine',scale:50000,name:'Calcários e arenitos',lithology:'limestone and sandstone',age:null},geometry},
  {unit:{collectionId:'CGP1M',featureId:'sintra',scale:1000000,name:'Granito biotítico de Sintra',lithology:'granite',age:null},geometry:sintraGeometry},
];
const region=OfflineLnegRegionSchema.parse({schemaVersion:2,contract:'topomare.rockdev.offline-geology.v2',revision:'1',
  releaseId:randomUUID(),manifestSha256:'a'.repeat(64),observedAt:new Date().toISOString(),
  bounds:{west:-9.12,east:-9.08,south:38.42,north:38.46},features,maps:[]});
const layers=MapLayerCatalogSchema.parse({...rasterMapLayers,layers:[{id:'lneg-rock-types',title:'Rock types',kind:'GEOLOGY',modality:null,
  revision:'1',availability:'READY',minimumZoom:8,maximumZoom:15,tiles:'rocktypes://live/{z}/{x}/{y}',legend:[],sources:[],
  cells:[],sourcesTruncated:false,footprint:null,offlineAllowed:true,delivery:'LIVE',
  provider:{title:'LNEG mapped lithology',attribution:'Synthetic LNEG fixture',url:'https://ogcapi.lneg.pt/collections',
    note:'Mapped polygon units at 1:50,000, 1:200,000 and 1:1,000,000 where available. Mixed units retain all named constituents. Zoom does not increase source accuracy.'}},...rasterMapLayers.layers]});
const service=new RockTypeService({forBounds:async(_bounds,scale)=>({observedAt:region.observedAt,
  features:features.filter(f=>f.unit.scale===scale).map(f=>({...f,bounds:f.unit.featureId==='sintra'?[-9.5,38.73,-9.35,38.84]:[-9.3,38.2,-8.9,38.7]}))})});
const jpeg=await sharp({create:{width:32,height:24,channels:3,background:'#ccbbaa'}}).jpeg().toBuffer();
function taggedPhoto(){
  const bytes=Buffer.alloc(160),v=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);
  bytes.set([73,73]);v.setUint16(2,42,true);v.setUint32(4,8,true);v.setUint16(8,1,true);
  v.setUint16(10,0x8825,true);v.setUint16(12,4,true);v.setUint32(14,1,true);v.setUint32(18,26,true);v.setUint16(26,4,true);
  for(const [i,tag,type,count,value] of [[0,1,2,2,78],[1,2,5,3,80],[2,3,2,2,87],[3,4,5,3,104]]){
    const at=28+i*12;v.setUint16(at,tag,true);v.setUint16(at+2,type,true);v.setUint32(at+4,count,true);
    if(type===2)bytes[at+8]=value;else v.setUint32(at+8,value,true);
  }
  for(const [offset,parts] of [[80,[38,26,24]],[104,[9,6,0]]])for(let i=0;i<3;i++){v.setUint32(offset+i*8,parts[i],true);v.setUint32(offset+i*8+4,1,true);}
  const app=Buffer.alloc(4);app.set([255,225]);app.writeUInt16BE(bytes.length+8,2);
  return Buffer.concat([jpeg.subarray(0,2),app,Buffer.from('Exif\0\0'),bytes,jpeg.subarray(2)]);
}
const tagged=taggedPhoto(),tile=await sharp({create:{width:256,height:256,channels:3,background:'#e4e7e3'}}).png().toBuffer();
if(!process.env.ROCKDEV_BROWSER_REUSE_BUILD)await build({root:path.join(repository,'apps/rockdev-web'),configFile:path.join(repository,'apps/rockdev-web/vite.config.ts'),
  logLevel:'warn',define:{__PROPOSAL_FIXTURE__:JSON.stringify({...fixture,region,layers}),
    'import.meta.env.VITE_ROCKDEV_OFFLINE_FIELD_ENABLED':'"true"'},
  plugins:[{name:'synthetic-workspace-entry',transformIndexHtml:{order:'pre',handler:html=>html.replace('/src/main.tsx','/test/browser-proposals-rocks.tsx')}}],
  build:{outDir:directory,emptyOutDir:true,target:'esnext'}});
const server=createServer(async(request,response)=>{
  try{
    const name=decodeURIComponent(new URL(request.url,'http://local').pathname),file=path.join(directory,name==='/'?'index.html':name);
    if(!file.startsWith(directory+path.sep))throw Error('outside fixture');
    const bytes=await readFile(file);
    response.writeHead(200,{'content-type':name.endsWith('.js')?'text/javascript':name.endsWith('.css')?'text/css':name.endsWith('.png')?'image/png':name.endsWith('.svg')?'image/svg+xml':'text/html',
      'cache-control':'public, max-age=3600'});response.end(bytes);
  }catch{response.writeHead(404);response.end();}
});
server.listen(0,'127.0.0.1');await once(server,'listening');const base=`http://127.0.0.1:${server.address().port}`;
const report=[];
const engines=process.env.ROCKDEV_BROWSER_ENGINE?[[process.env.ROCKDEV_BROWSER_ENGINE,process.env.ROCKDEV_BROWSER_ENGINE==='firefox'?firefox:chromium]]:
  [['chromium',chromium],['firefox',firefox],['mobile chromium',chromium]];
try{
  for(const [name,engine] of engines){
    const browser=engine===firefox?await engine.launch({headless:true}):await engine.launch({headless:true,
      executablePath:process.env.CHROMIUM_BINARY??'/usr/lib64/chromium-browser/chromium-browser',args:['--no-sandbox','--enable-unsafe-swiftshader']});
    try{
      const context=await browser.newContext({viewport:name.startsWith('mobile')?{width:390,height:844}:{width:1440,height:900},
        hasTouch:name.startsWith('mobile')});
      await context.addInitScript(()=>Object.defineProperty(navigator.storage,'persisted',{value:async()=>true}));
      await context.addInitScript(identity=>{
        // Connectivity is synthetic in this UI journey. Answer its probes in
        // the page so a busy software renderer cannot turn fixture latency into
        // a real offline transition. Explicit disconnection still uses fetch.
        const nativeFetch=window.fetch;
        window.fetch=(input,options)=>{
          const path=new URL(input instanceof Request?input.url:String(input),location.href).pathname;
          if(navigator.onLine&&(path==='/api/health/live'||path==='/platform-api/v1/auth/session')){
            return Promise.resolve(Response.json(path==='/api/health/live'?{ok:true}:{authenticated:true,user:identity}));
          }
          return nativeFetch(input,options);
        };
      },fixture.snapshot.identity);
      await context.addInitScript(()=>{
        const NativeWorker=window.Worker;
        window.Worker=class extends NativeWorker{
          postMessage(value,...options){
            if(value instanceof File&&value.name==='slow-gps.jpg')window.finishPhotoRead=()=>super.postMessage(value,...options);
            else super.postMessage(value,...options);
          }
        };
      });
      await context.addInitScript(()=>localStorage.setItem('rockdev-map-layers-v1',JSON.stringify([
        {id:'lneg-rock-types',visible:false,opacity:0.65},{id:'discovery-elevation',visible:false,opacity:1},
        {id:'lneg-geological-sheets',visible:false,opacity:0.65},{id:'ortofotos',visible:true,opacity:1}])));
      const page=await context.newPage(),errors=[],mutations=[],uploads=[],unexpected=[],tileRequests=[];
      page.setDefaultTimeout(45000);
      page.on('pageerror',error=>errors.push(String(error)));
      page.on('console',message=>{if(message.type()==='error')process.stderr.write('browser console: '+message.text()+'\n');});
      page.on('pageerror',error=>process.stderr.write('browser page error: '+String(error)+'\n'));
      const fulfill=async(route,value,status=200,type='application/json')=>route.fulfill({status,contentType:type,
        body:Buffer.isBuffer(value)?value:type==='application/json'?JSON.stringify(value):value});
      const photos=photoTopoFixture(fulfill,base,jpeg),created=new Map();
      await context.route('**/*',async route=>{
        const request=route.request(),url=new URL(request.url()),p=url.pathname;
        try{
          if(url.hostname==='browser-fixture.invalid')return fulfill(route,tile,200,'image/png');
          if(url.origin!==base)throw Error('Non-fixture request '+url.origin+p);
          if(p.startsWith('/__photo_fixture__/upload/'))uploads.push(request.postDataBuffer());
          if(await photos.handle(route,{url:request.url(),method:request.method(),postData:request.postData()}))return;
          if(p==='/platform-api/v1/auth/session')return fulfill(route,{authenticated:true,user:fixture.snapshot.identity});
          if(!p.startsWith('/api/'))return route.continue();
          if(p==='/api/health/live')return fulfill(route,{ok:true});
          if(p==='/api/v2/rockdev/maps/3d/configuration')return fulfill(route,{schemaVersion:2,
            providers:['cesium-ion','google-maps'].map(provider=>({provider,selectionRevision:1,available:false,accounts:[],budget:{provider,
              verified:false,allowed:false,reason:'UNVERIFIED',monthlyLimit:0,monthlyUsed:0,monthlyRemaining:0,todayRelease:0,carriedBalance:0,availableToday:0,developmentUsed:0}}))});
          if(p==='/api/v1/rockdev/map-appearance')return fulfill(route,{schemaVersion:1,revision:1,
            containerColors:DEFAULT_CONTAINER_BOUNDARY_COLORS,updatedAt:region.observedAt,updatedBy:null});
          if(p==='/api/v4/rockdev/map-preferences')return fulfill(route,{schemaVersion:1,actorId:fixture.snapshot.identity.id,categories:['OUTDOORS']});
          if(p==='/api/v5/rockdev/map-catalog')return fulfill(route,{message:'Legacy catalogue fixture'},404);
          if(request.method()==='POST'){
            const body=request.postDataJSON();
            if(p==='/api/v4/rockdev/actors/labels')return fulfill(route,{labels:body.ids.map(id=>({id,displayName:'Fixture actor'}))});
            if(p==='/api/v5/rockdev/geology/context')return fulfill(route,{schemaVersion:5,contract:'topomare.rockdev.geology-context.v5',
              observedAt:region.observedAt,source:'LNEG OGC API',samples:body.coordinates.map(coordinate=>({coordinate,status:'MAPPED',selectedScale:50000,maps:[],units:[features[1].unit]}))});
            if(p==='/api/v4/rockdev/places/point-proposals'){
              mutations.push(body);const place={...reviewedPlace({...body,lifecycle:'POTENTIAL_UNVISITED'}),placeId:randomUUID(),
                featureKind:body.featureKind,location:body.location,positionSource:body.positionSource};
              created.set(place.placeId,place);photos.places.set(place.placeId,place);return fulfill(route,{place,replayed:false});
            }
          }
          if(p==='/api/v5/rockdev/workspace-bootstrap')return fulfill(route,{...bootstrap,capabilities:{...bootstrap.capabilities,canAddBoulder:true,canAddPhoto:true}});
          if(p==='/api/v4/rockdev/map-catalog')return fulfill(route,catalog);
          if(p==='/api/v4/rockdev/map-layers')return fulfill(route,layers);
          if(p==='/api/v5/rockdev/geology/legends')return fulfill(route,{schemaVersion:5,contract:'topomare.rockdev.geology-legends.v5',
            observedAt:region.observedAt,page:1,pageSize:20,total:1,maps:[{id:'fixture-sheet',revision:'7',scale:50000,
              title:'Carta Geológica de Portugal · Sintra, Cascais e arredores · Folha de demonstração com título longo',
              sourcePage:'https://geoportal.lneg.pt/pt/dados_abertos/cartografia_geologica/cgp50k/',legendCount:1}]});
          const match=p.match(/^\/api\/v1\/rockdev\/geology\/rock-types\/tiles\/(\d+)\/(\d+)\/(\d+)$/);
          if(match){tileRequests.push(p);return fulfill(route,await service.tile({z:match[1],x:match[2],y:match[3]}));}
          if(p==='/api/v1/rockdev/grouping-policy')return fulfill(route,{schemaVersion:1,revision:1,distances:{sectorMetres:50,areaMetres:500,regionMetres:5000},updatedAt:region.observedAt,updatedBy:null});
          if(p==='/api/v1/rockdev/map-nodes/viewport'){
            const eligible=[...created.values()];return fulfill(route,{schemaVersion:1,contract:'topomare.rockdev.map-nodes.v1',
              places:eligible,nodes:buildMapNodesV1(eligible,Number(url.searchParams.get('zoom'))),truncated:false});
          }
          if(p==='/api/v7/rockdev/places/viewport')return fulfill(route,{...places,places:[...created.values()]});
          if(p==='/api/v4/rockdev/places/parent-candidates')return fulfill(route,{schemaVersion:2,contract:'topomare.rockdev.parent-candidates.v2',
            childKind:url.searchParams.get('kind'),location:{type:'Point',coordinates:[Number(url.searchParams.get('longitude')),Number(url.searchParams.get('latitude'))]},candidates:[]});
          if(p==='/api/v4/rockdev/coverage')return fulfill(route,coverage);
          if(p==='/api/v4/rockdev/coverage/status')return fulfill(route,coverageStatus);
          if(p==='/api/v5/rockdev/detector/status')return fulfill(route,url.searchParams.get('detail')==='learning-evidence'?learningEvidence:zeroStatus);
          if(p==='/api/v1/rockdev/detector/learning-evidence')return fulfill(route,learningEvidence);
          if(p==='/api/v7/rockdev/detector/coverage')return fulfill(route,emptyScanCoverage);
          if(p==='/api/v6/rockdev/detector/candidates/map')return fulfill(route,{schemaVersion:6,contract:'topomare.rockdev.discovery-map.v6',candidates:[],nextCursor:null});
          if(p.startsWith('/api/v5/rockdev/places/')){
            const place=created.get(p.split('/').at(-1));if(place)return fulfill(route,{schemaVersion:5,contract:'topomare.rockdev.place-detail.v5',
              place,capabilities:Object.fromEntries(['rename','lifecycle','position','geometry'].map(k=>[k,{transport:'DIRECT'}]))});
          }
          if(p.match(/^\/api\/v6\/rockdev\/detector\/places\/[^/]+\/source$/))return fulfill(route,null);
          if(p.endsWith('/collaboration'))return fulfill(route,{sequence:0,leases:[],presence:[],activity:[]});
          if(p.endsWith('/events'))return fulfill(route,'',200,'text/event-stream');
          throw Error('Unrecognized fixture '+request.method()+' '+p);
        }catch(error){unexpected.push(String(error));process.stderr.write('fixture error: '+String(error)+'\n');await fulfill(route,{message:String(error)},503);}
      });
      await page.goto(base);await page.waitForFunction(photosOnly=>window.proposalAssetsCached&&
        (photosOnly?window.proposalFixture?.map?.getLayer('rockdev-places'):window.proposalFixture?.map?.isStyleLoaded()),photosOnly,{timeout:90000});
      process.stdout.write(name+': workspace ready\n');
      const viewOptions=page.locator('.workspace-view-label:visible');
      assert.deepEqual(await viewOptions.allTextContents(),['Map','List']);
      assert.equal(await viewOptions.locator('svg[aria-hidden="true"]').count(),2);
      const activate=locator=>name.startsWith('mobile')?locator.tap():locator.click();
      // There is no Hide panel: a mode closes from its chrome, a tool or selection panel from its X.
      const panelClose=()=>page.locator('#workspace-context .workspace-mode-close:visible, .workspace-detail-panel:not([hidden]) .workspace-panel-heading-actions [aria-label="Close selection"]:visible').first();
      async function chooseMethod(method){
        const propose=page.getByRole('button',{name:/^(Add|Add boulder)$/}).filter({visible:true}).first();
        if(!await propose.isVisible()){
          // Closing retains the draft; closing whatever panel remains then reveals the floating button.
          if(await page.locator('.create-location-card:visible').count()){
            await activate(page.getByRole('button',{name:'Close selection',exact:true}));
            await page.locator('.create-location-card:visible').waitFor({state:'hidden'});
          }
          if(await panelClose().isVisible())await activate(panelClose());
          await propose.waitFor({state:'visible'});
        }
        if(!await page.locator('.create-location-card:visible').count()){
          await activate(propose);const item=page.getByRole('menuitem',{name:'Add boulder',exact:true});
          if(await item.waitFor({timeout:3000}).then(()=>true,()=>false))await activate(item);
        }
        await activate(page.locator('.create-location-card .ant-segmented').getByText(method==='From coordinates'?'Coordinates':'Photo',{exact:true}));
        await page.locator('[data-proposal-method="'+(method==='From coordinates'?'coordinates':'photo')+'"]').waitFor();
        process.stdout.write(name+': opened '+method+'\n');
      }
      async function fromPhoto(buffer=tagged,filename='field-gps.jpg'){
        await chooseMethod('From geotagged photo');
        const chooser=page.waitForEvent('filechooser');
        await activate(page.getByRole('button',{name:/^(Choose|Replace) geotagged photo$/}));
        await (await chooser).setFiles({name:filename,mimeType:'image/jpeg',buffer});
        await page.waitForFunction(()=>!document.body.textContent.includes('Reading photo GPS…'));
      }
      const camera=()=>page.evaluate(()=>{const m=window.proposalFixture.map,r=m.getContainer().getBoundingClientRect();
        return {center:m.getCenter().toArray(),zoom:m.getZoom(),pitch:m.getPitch(),bearing:m.getBearing(),frame:[r.x,r.y,r.width,r.height],maps:document.querySelectorAll('.maplibregl-map').length};});
      if(!process.env.ROCKDEV_BROWSER_ROCKS_ONLY){
      const propose=page.getByRole('button',{name:/^(Add|Add boulder)$/}).filter({visible:true}).first();
      await activate(propose);await page.getByRole('menuitem',{name:'Add boulder',exact:true}).waitFor();
      assert.equal(await page.locator('.create-location-card').count(),0,'Opening the menu does not create a draft');
      const menu=await page.locator('.proposal-method-menu:visible').boundingBox();
      const viewport=page.viewportSize();
      assert.ok(menu.x>=0&&menu.y>=0&&menu.x+menu.width<=viewport.width&&menu.y+menu.height<=viewport.height);
      if(name.startsWith('mobile')){
        const trigger=await propose.boundingBox();assert.ok(menu.y+menu.height<=trigger.y+1,'Mobile choices open above the floating button');
        for(const item of await page.getByRole('menuitem').all())assert.ok((await item.boundingBox()).height>=48);
      }
      if(evidence)await page.screenshot({path:path.join(evidence,name.replaceAll(' ','-')+'-proposal-menu.png')});
      await page.keyboard.press('Escape');await page.getByRole('menuitem',{name:'From coordinates',exact:true}).waitFor({state:'hidden'});
      assert.equal(await propose.evaluate(element=>element===document.activeElement),true);
      await activate(propose);await activate(propose);await page.getByRole('menuitem',{name:'From coordinates',exact:true}).waitFor({state:'hidden'});
      await activate(propose);await page.locator('.maplibregl-canvas').click({position:{x:80,y:160}});
      await page.getByRole('menuitem',{name:'From coordinates',exact:true}).waitFor({state:'hidden'});
      await chooseMethod('From coordinates');
      assert.equal(await page.getByLabel('Choose geotagged proposal photo',{exact:true}).count(),0);
      await page.getByLabel('Location name (optional)',{exact:true}).fill('Preserved through entry changes');
      await page.getByLabel('Latitude',{exact:true}).fill('38.45');await page.getByLabel('Longitude',{exact:true}).fill('-9.12');
      await page.getByLabel('Latitude',{exact:true}).focus();await page.keyboard.press('Tab');
      assert.equal(await page.getByLabel('Longitude',{exact:true}).evaluate(element=>element===document.activeElement),true);
      await page.getByLabel('Choose boulder photos',{exact:true}).setInputFiles({name:'ordinary-gps.jpg',mimeType:'image/jpeg',buffer:tagged});
      assert.equal(Number(await page.getByLabel('Latitude',{exact:true}).inputValue()),38.45,'Ordinary attachments do not read GPS');
      await chooseMethod('From geotagged photo');
      assert.equal(await page.getByLabel('Location name (optional)',{exact:true}).inputValue(),'Preserved through entry changes');
      await page.getByText('ordinary-gps.jpg',{exact:true}).waitFor();
      await page.getByLabel('Choose geotagged proposal photo',{exact:true}).setInputFiles({name:'slow-gps.jpg',mimeType:'image/jpeg',buffer:tagged});
      await page.getByText('Reading photo GPS…',{exact:true}).waitFor();
      await chooseMethod('From coordinates');
      await page.getByLabel('Latitude',{exact:true}).fill('38.46');
      await page.evaluate(()=>window.finishPhotoRead());await page.waitForTimeout(500);
      assert.equal(Number(await page.getByLabel('Latitude',{exact:true}).inputValue()),38.46,'A stale GPS read must not overwrite newer input');
      await page.getByText('slow-gps.jpg',{exact:true}).waitFor();
      await activate(page.getByRole('button',{name:'Discard draft',exact:true}));
      await page.locator('.create-location-card:visible').waitFor({state:'hidden'});
      if(await panelClose().isVisible())await activate(panelClose());
      await page.locator('.maplibregl-canvas').click({button:'right',position:{x:110,y:210}});
      await page.getByRole('menuitem',{name:'Add boulder here',exact:true}).click();
      await page.locator('[data-proposal-method="map"]').waitFor();
      assert.equal(await page.getByLabel('Choose geotagged proposal photo',{exact:true}).count(),0);
      assert.ok(Number.isFinite(Number(await page.getByLabel('Latitude',{exact:true}).inputValue())));
      await activate(page.getByRole('button',{name:'Discard draft',exact:true}));
      await page.locator('.create-location-card:visible').waitFor({state:'hidden'});
      process.stdout.write(name+': proposal methods, draft retention, coordinate order and stale GPS checked\n');
      await fromPhoto();await page.getByText('Photo GPS records the camera location.',{exact:false}).waitFor();
      process.stdout.write(name+': photo GPS imported\n');
      assert.equal(Number(await page.getByLabel('Longitude',{exact:true}).inputValue()),-9.1);
      assert.equal(Number(await page.getByLabel('Latitude',{exact:true}).inputValue()),38.44);
      await page.getByLabel('Location name (optional)',{exact:true}).fill('Synthetic GPS photo proposal');
      await page.getByLabel('Working notes',{exact:true}).fill('Retain these field notes');
      await page.getByLabel('Longitude',{exact:true}).fill('-9.111');
      const replace=async(filename)=>{
        const chooser=page.waitForEvent('filechooser');
        await activate(page.getByRole('button',{name:'Replace geotagged photo',exact:true}));
        await (await chooser).setFiles({name:filename,mimeType:'image/jpeg',buffer:tagged});
        await page.getByRole('button',{name:'Keep current coordinates',exact:true}).waitFor();
      };
      await replace('replacement-gps.jpg');
      await chooseMethod('From coordinates');
      assert.equal(await page.getByRole('button',{name:'Keep current coordinates',exact:true}).count(),0);
      await chooseMethod('From geotagged photo');
      await page.getByRole('button',{name:'Keep current coordinates',exact:true}).waitFor();
      assert.equal(await page.getByLabel('Location name (optional)',{exact:true}).inputValue(),'Synthetic GPS photo proposal');
      assert.equal(await page.getByLabel('Working notes',{exact:true}).inputValue(),'Retain these field notes');
      assert.equal(Number(await page.getByLabel('Longitude',{exact:true}).inputValue()),-9.111);
      await activate(page.getByRole('button',{name:'Keep current coordinates',exact:true}));
      await page.getByText('replacement-gps.jpg',{exact:true}).waitFor();
      assert.equal(await page.getByText('field-gps.jpg',{exact:true}).count(),0);
      await replace('correct-field-gps.jpg');
      await activate(page.getByRole('button',{name:'Use photo coordinates',exact:true}));
      assert.equal(await page.getByText('replacement-gps.jpg',{exact:true}).count(),0);
      await page.getByText('correct-field-gps.jpg',{exact:true}).waitFor();
      await activate(page.getByRole('button',{name:'Create',exact:true}));await page.getByText('Boulder saved',{exact:true}).waitFor();
      process.stdout.write(name+': first place created\n');
      await activate(page.getByRole('button',{name:'Retry',exact:true}));
      await page.waitForFunction(()=>!document.body.textContent.includes('Upload needs attention'));
      process.stdout.write(name+': protected upload recovered\n');
      assert.equal(mutations.length,1);assert.equal(mutations[0].positionSource,'GPS');
      assert.deepEqual(mutations[0].location.coordinates,[-9.1,38.44]);
      assert.ok(uploads.length>=1);assert.ok(uploads.every(bytes=>bytes.equals(tagged)));
      assert.equal(new Set(photos.writes.filter(w=>w.path.endsWith('/photo-uploads')).map(w=>w.body.mutationId)).size,1);
      assert.ok(photos.writes.filter(w=>w.path.endsWith('/photo-uploads')).every(w=>w.body.fileName==='correct-field-gps.jpg'));
      process.stdout.write(name+': permanent photo replacement preserved fields and uploaded only the replacement\n');
      // Import into an existing draft, explicitly preserve or replace coordinates.
      await chooseMethod('From coordinates');
      await page.getByLabel('Location name (optional)',{exact:true}).fill('Draft retained');
      await page.getByLabel('Longitude',{exact:true}).fill('-9.111');await page.getByLabel('Latitude',{exact:true}).fill('38.445');
      await fromPhoto();await activate(page.getByRole('button',{name:'Keep current coordinates',exact:true}));
      assert.equal(await page.getByLabel('Location name (optional)',{exact:true}).inputValue(),'Draft retained');
      assert.equal(Number(await page.getByLabel('Longitude',{exact:true}).inputValue()),-9.111);
      await fromPhoto(tagged,'second-gps.jpg');await activate(page.getByRole('button',{name:'Use photo coordinates',exact:true}));
      await page.getByLabel('Longitude',{exact:true}).fill('-9.1001');
      await activate(page.getByRole('button',{name:'Create',exact:true}));await page.getByText('Boulder saved',{exact:true}).waitFor();
      assert.equal(mutations[1].positionSource,'MANUAL');
      process.stdout.write(name+': draft coordinates preserved and edited\n');
      // Untagged photo stays attached and can be proposed as a Short cliff.
      await fromPhoto(jpeg,'untagged.jpg');await page.getByText('This photo has no embedded GPS.',{exact:false}).waitFor();
      await page.getByLabel('Location name (optional)',{exact:true}).fill('Synthetic short cliff');
      const physical=page.getByLabel('Physical feature',{exact:true});await physical.focus();
      await physical.press('ArrowDown');await physical.press('ArrowDown');await physical.press('Enter');
      await page.getByLabel('Longitude',{exact:true}).fill('-9.102');await page.getByLabel('Latitude',{exact:true}).fill('38.441');
      await activate(page.getByRole('button',{name:'Create',exact:true}));await page.getByText('Boulder saved',{exact:true}).waitFor();
      assert.equal(mutations[2].featureKind,'LOW_CLIFF');assert.equal(mutations[2].positionSource,'MANUAL');
      process.stdout.write(name+': untagged Short cliff created\n');
      }
      const z=15,n=2**z,x=Math.floor((-9.1+180)/360*n),y=Math.floor((1-Math.asinh(Math.tan(38.44*Math.PI/180))/Math.PI)/2*n);
      let livePixels,savedPixels;
      if(!photosOnly){
      // Actual MapLibre raster and browser worker, without camera or layout movement.
      await page.locator('.rockdev-map-legend > summary').click();
      process.stdout.write(name+': map legend opened\n');
      await page.getByText('Raster maps',{exact:true}).click();
      await page.getByRole('switch',{name:'Show Rock types',exact:true}).click();
      await page.waitForFunction(()=>window.proposalFixture.map.isSourceLoaded('rockdev-raster-lneg-rock-types'));
      const rows=page.locator('.raster-layer-row');
      const titles=await rows.locator('.map-tool-toggle').allTextContents();
      assert.equal(titles.indexOf('Rock types'),titles.indexOf('LNEG · Cartas geológicas 1:50 000')+1);
      const tree=page.getByRole('region',{name:'Rock-type filters',exact:true});
      await tree.getByRole('button',{name:'All',exact:true}).click();
      await page.getByText('All rock types selected · Layer on',{exact:true}).waitFor();
      const before=await camera(),apiCount=tileRequests.length;
      const canvas=page.locator('canvas.maplibregl-canvas');
      const colored=await canvas.screenshot();
      process.stdout.write(name+': selected rock pixels captured\n');
      await tree.getByRole('button',{name:'None',exact:true}).click();
      await page.waitForFunction(()=>window.proposalFixture.map.isSourceLoaded('rockdev-raster-lneg-rock-types'));
      const blank=await canvas.screenshot();assert.notDeepEqual(colored,blank);
      await tree.getByRole('checkbox',{name:'Sedimentary',exact:true}).click();
      await page.waitForFunction(()=>window.proposalFixture.map.isSourceLoaded('rockdev-raster-lneg-rock-types'));
      assert.equal(tileRequests.length,apiCount,'filter changes must reuse the unit index');
      assert.deepEqual(await camera(),before,'tree changes must preserve frame and camera');
      const panel=await page.locator('.rockdev-map-legend').boundingBox();assert.ok(panel.width<=238);
      if(name.startsWith('mobile')){
        const sheet=await page.getByRole('complementary',{name:'Workspace context',exact:true}).boundingBox();
        assert.ok(panel.y+panel.height<=sheet.y,'Map layers must stay above the open mobile panel');
      }
      await tree.getByLabel('Search rock types',{exact:true}).fill('calcário');
      await tree.getByRole('checkbox',{name:'Limestone',exact:true}).uncheck();
      await tree.getByLabel('Search rock types',{exact:true}).fill('');
      assert.equal(await tree.getByRole('checkbox',{name:'Sedimentary',exact:true}).evaluate(el=>el.indeterminate),true);
      // The reported Sintra view must change actual map pixels with Plutonic,
      // survive zooming both ways, and inspect the same granite unit.
      if(process.env.ROCKDEV_BROWSER_LEGEND_ONLY){
        await tree.getByLabel('Search rock types',{exact:true}).fill('');
        await tree.getByRole('button',{name:'None',exact:true}).click();
        await page.evaluate(()=>window.proposalFixture.map.jumpTo({center:[-9.42253,38.77564],zoom:15.39733}));
        await page.waitForFunction(()=>window.proposalFixture.map.isSourceLoaded('rockdev-raster-lneg-rock-types'));
        const sintraBlank=await canvas.screenshot(),sintraCamera=await camera();
        await tree.getByRole('button',{name:'Expand Igneous',exact:true}).click();
        await tree.getByRole('checkbox',{name:'Plutonic',exact:true}).click();
        await page.waitForFunction(()=>window.proposalFixture.map.isSourceLoaded('rockdev-raster-lneg-rock-types'));
        assert.notDeepEqual(await canvas.screenshot(),sintraBlank);
        assert.deepEqual(await camera(),sintraCamera);
        const inspection=await page.evaluate(()=>window.proposalFixture.inspect('live',[-9.42253,38.77564]));
        assert.match(inspection.samples[0].note,/Granito biotítico de Sintra/);
        process.stdout.write(name+': Sintra plutonic pixels verified\n');
        for(const zoom of [12.27,8,15.39733]){
          await page.evaluate(zoom=>window.proposalFixture.map.jumpTo({zoom}),zoom);
          await page.waitForFunction(()=>window.proposalFixture.map.isSourceLoaded('rockdev-raster-lneg-rock-types'));
        }
        for(const row of await rows.all())await row.getByText('Legend & source',{exact:true}).click();
        const overflow=await page.locator('.rockdev-map-legend').evaluate(legend=>{
          const bounds=legend.getBoundingClientRect(),bad=[];
          const walker=document.createTreeWalker(legend,NodeFilter.SHOW_TEXT);
          while(walker.nextNode()){
            const node=walker.currentNode;if(!node.textContent.trim()||!node.parentElement?.checkVisibility())continue;
            const range=document.createRange();range.selectNodeContents(node);
            for(const rect of range.getClientRects())if(rect.width&&(rect.left<bounds.left-1||rect.right>bounds.right+1))bad.push(node.textContent.trim());
          }
          for(const toggle of legend.querySelectorAll('[role="switch"]')){const rect=toggle.getBoundingClientRect();
            if(rect.width&&(rect.left<bounds.left||rect.right>bounds.right))bad.push(toggle.getAttribute('aria-label'));}
          return bad;
        });assert.deepEqual(overflow,[],'legend text and switches must fit its fixed width');
        await tree.getByRole('button',{name:'All',exact:true}).click();
        await page.evaluate(()=>window.proposalFixture.map.jumpTo({zoom:6.27919}));
        await page.getByText('All rock types selected · Zoom in to see shading',{exact:true}).waitFor();
        assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
        if(evidence)await page.screenshot({path:path.join(evidence,name.replaceAll(' ','-')+'.png'),fullPage:true});
        report.push({browser:name,geologyAdjacent:true,legendTextFits:true,filterStatus:true,sintraGranitePixels:true,
          zoomSequence:true,mapFrameAndCameraStable:true,filterNetworkReuse:true});
        process.stdout.write(JSON.stringify(report.at(-1))+'\n');continue;
      }
      // The exact shared polygon source produces identical retained offline pixels.
      livePixels=await page.evaluate(({z,x,y,selection})=>window.proposalFixture.render('live',selection,z,x,y),{z,x,y,selection:DEFAULT_ROCK_TYPE_SELECTION});
      const liveInspection=await page.evaluate(()=>window.proposalFixture.inspect('live',[-9.1,38.44]));
      assert.match(liveInspection.samples[0].note,/Calcários e arenitos/);assert.match(liveInspection.samples[0].note,/50,000/);
      }
      await context.setOffline(true);
      // After disconnecting, only the installed service worker may answer reads.
      // Firefox's route interception otherwise interferes with native navigation.
      await context.unroute('**/*');
      await page.evaluate(()=>{window.proposalFixture.connection(false);window.proposalFixture.mountArea();});
      if(!photosOnly){
      savedPixels=await page.evaluate(({z,x,y,selection})=>window.proposalFixture.render('offline',selection,z,x,y),{z,x,y,selection:DEFAULT_ROCK_TYPE_SELECTION});
      assert.deepEqual(savedPixels,livePixels);
      const savedInspection=await page.evaluate(()=>window.proposalFixture.inspect('offline',[-9.1,38.44]));
      assert.match(savedInspection.samples[0].note,/limestone/);assert.match(savedInspection.samples[0].note,/sandstone/);
      assert.doesNotMatch(savedInspection.samples[0].note,/Granito/);
      const empty=await page.evaluate(({z,x,y})=>window.proposalFixture.render('offline',[],z,x,y),{z,x,y});assert.ok(empty.every(v=>v===0));
      // Frozen polygon extends beyond the saved bounds, but its shading must not.
      const outsideX=Math.floor((-9.2+180)/360*n);
      const outside=await page.evaluate(({z,x,y})=>window.proposalFixture.render('offline',['limestone'],z,x,y),{z,x:outsideX,y});assert.ok(outside.every(v=>v===0));
      // Offline GPS worker comes from the same precached asset shell; no saved area is required for authoring.
      await page.locator('.rockdev-map-legend > summary').click();
      }
      await fromPhoto(tagged,'offline-field-gps.jpg');
      await page.getByLabel('Location name (optional)',{exact:true}).fill('Offline GPS outside saved area');
      await page.getByLabel('Longitude',{exact:true}).fill('-9.3');
      await activate(page.getByRole('button',{name:'Create',exact:true}));await page.getByText('Geotagged Boulder queued for sync',{exact:true}).waitFor();
      const recovered=await page.evaluate(()=>window.proposalFixture.restart());
      assert.equal(recovered.entries.length,1);const batch=recovered.entries[0].batch;
      assert.equal(batch.schemaVersion,9);assert.deepEqual(batch.operations.map(op=>op.kind),['BOULDER_CREATE','PHOTO_ADD']);
      assert.equal(batch.operations[0].positionSource,'MANUAL');
      assert.deepEqual(batch.operations[0].location.coordinates,[-9.3,38.44]);
      assert.equal(batch.operations[1].boulder.localPlaceId,batch.operations[0].localPlaceId);
      assert.ok(batch.operations[1].dependsOn.includes(batch.operations[0].operationId));
      assert.equal(recovered.objects[0].foreign,false);assert.ok(Buffer.from(recovered.objects[0].bytes).equals(tagged));
      assert.equal(batch.operations[1].photo.sha256,createHash('sha256').update(tagged).digest('hex'));
      await page.evaluate(()=>history.replaceState(null,'','/?offline=1'));await page.reload({waitUntil:'domcontentloaded'});
      await page.waitForFunction(()=>window.proposalAssetsCached&&window.proposalFixture);
      const restarted=await page.evaluate(()=>window.proposalFixture.restart());
      assert.equal(restarted.entries[0].batch.batchId,batch.batchId);assert.ok(Buffer.from(restarted.objects[0].bytes).equals(tagged));
      if(!photosOnly){
      const coldPixels=await page.evaluate(({z,x,y,selection})=>window.proposalFixture.render('offline',selection,z,x,y),{z,x,y,selection:DEFAULT_ROCK_TYPE_SELECTION});
      assert.deepEqual(coldPixels,savedPixels,'A fresh offline geology worker must reopen after a cold restart');
      }
      await fromPhoto(tagged,'cold-restart-gps.jpg');
      assert.equal(Number(await page.getByLabel('Latitude',{exact:true}).inputValue()),38.44);
      assert.equal(Number(await page.getByLabel('Longitude',{exact:true}).inputValue()),-9.1);
      assert.deepEqual(unexpected,[]);assert.deepEqual(errors,[]);
      if(evidence){await page.screenshot({path:path.join(evidence,name.replaceAll(' ','-')+'.png'),fullPage:true});}
      report.push({browser:name,onlinePhotoProposals:mutations.length,originalPhotoPreserved:true,lostAcknowledgementDeduplicated:!process.env.ROCKDEV_BROWSER_ROCKS_ONLY,
        ...(!photosOnly?{triStateFilters:true,filterNetworkReuse:true,mapFrameAndCameraStable:true,offlinePixelsMatch:true,
          outsideCoverageTransparent:true}:{}),offlineJournal:9,coldRestartRetained:true,protectedAccountIsolation:true});
      process.stdout.write(JSON.stringify(report.at(-1))+'\n');
    }catch(error){
      for(const context of browser.contexts())for(const page of context.pages()){
        if(evidence)await page.screenshot({path:path.join(evidence,name.replaceAll(' ','-')+'-failure.png'),fullPage:true}).catch(()=>undefined);
        process.stderr.write(JSON.stringify({browser:name,body:(await page.locator('body').innerText()).slice(-6000),
          fixture:await page.evaluate(async()=>({errors:window.proposalFixture?.errors,ready:window.proposalAssetsCached,worker:!!navigator.serviceWorker.controller,
            registrations:(await navigator.serviceWorker.getRegistrations()).map(r=>({scope:r.scope,installing:r.installing?.state,active:r.active?.state,waiting:r.waiting?.state}))}))})+'\n');
      }
      process.stderr.write(name+': '+String(error)+'\n');throw error;
    }
    finally{await browser.close();}
  }
  if(evidence)await import('node:fs/promises').then(fs=>fs.writeFile(path.join(evidence,'report.json'),JSON.stringify(report,null,2)+'\n'));
}finally{server.close();if(!process.env.ROCKDEV_BROWSER_BUILD_DIRECTORY)await rm(directory,{recursive:true,force:true});}

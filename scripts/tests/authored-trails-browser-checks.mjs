import assert from 'node:assert/strict';
import {join} from 'node:path';
import {randomUUID,createHash,generateKeyPairSync,sign} from 'node:crypto';
import {photoBrowserFixture} from '../../apps/rockdev-web/test/offline-photo-browser-fixture.ts';
import {canonicalJson,RockdevOfflineWorkspaceManifestV15Schema,RockdevOfflineSyncBatchV12Schema,RockdevOfflineSyncReceiptV12Schema,trailOperationRequest} from '@topomare/rockdev-contracts';
import {ApproachCreateRequestV3Schema,createApproachRecordV3,RockdevPlaceV5Schema,RockdevPlaceDetailV6Schema,RockdevAccessPlaceResponseV3Schema,TrailCreateRequestSchema,TrailUpdateRequestSchema,createTrailRecord,updateTrailRecord} from '@topomare/rockdev-contracts';
import {nativeMapSnapshot} from './map-retention-browser-checks.mjs';
export function authoredTrailsFixture(){
 const actor='10000000-0000-4000-8000-000000000099',sectorId=randomUUID(),parkingId=randomUUID(),at='2026-10-16T12:00:00.000Z';
 const sector=RockdevPlaceV5Schema.parse({placeId:sectorId,name:'Independent trail fixture Sector',kind:'SECTOR',parentPlaceId:null,depth:0,source:'DIRECT',lifecycle:'DEVELOPMENT_STARTED',
  labelPoint:{type:'Point',coordinates:[-9.15,38.75]},footprint:{type:'Polygon',coordinates:[[[-9.151,38.749],[-9.149,38.749],[-9.149,38.751],[-9.151,38.751],[-9.151,38.749]]]},
  footprintMode:'CURATED',revealChildrenAtZoom:16,aggregateRevision:1,geometryRevision:1,characteristics:[],createdAt:at,updatedAt:at,
  management:{renameMode:'DIRECT',deletion:{status:'ALLOWED',blockers:[]}}});
 const access=RockdevAccessPlaceResponseV3Schema.parse({schemaVersion:3,contract:'topomare.rockdev.access.v3',placeId:sectorId,placeKind:'SECTOR',
  parkings:[{parkingId,name:'Existing parking without access point',location:{type:'Point',coordinates:[-9.15,38.75]},provenance:{source:'MANUAL'},placeIds:[sectorId],aggregateRevision:1,geometryRevision:1}],
  approaches:[],ownerContext:[],network:null,snapRadiusMetres:25,preferenceRevision:1});
 const edge={edgeId:'osm-way-77-0-1',wayId:'77',fromNode:'1',toNode:'2',nodeIds:['1','2'],coordinates:[[-9.15,38.75],[-9.149,38.75]],direction:'BOTH',tags:{highway:'path'}};
 const shard={schemaVersion:1,contract:'topomare.rockdev.approach-network-shard.v1',releaseId:'trail-fixture',shardId:'local',bounds:[-9.16,38.74,-9.14,38.76],edges:[edge]},shardBytes=canonicalJson(shard),digest=value=>createHash('sha256').update(value).digest('hex');
 const manifest={schemaVersion:1,contract:'topomare.rockdev.approach-network.v1',releaseId:'trail-fixture',createdAt:at,source:{kind:'OSM_HIGHWAY',snapshot:'fixture',sha256:'a'.repeat(64),license:'ODbL-1.0',attribution:'OSM synthetic fixture'},
  shards:[{shardId:'local',bounds:shard.bounds,sha256:digest(shardBytes),byteSize:Buffer.byteLength(shardBytes),path:'approach-network/local.json'}]},manifestBytes=canonicalJson(manifest);
 access.network={releaseId:'trail-fixture',manifestSha256:digest(manifestBytes)};
 const records=new Map(),writes=[],receipts=new Map(),control={offline:false};
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 return {sectorId,records,writes,control,access,async route(route,headers){
  const path=new URL(route.request().url()).pathname,method=route.request().method(),json=value=>route.fulfill({json:value,headers});
  if(control.offline&&(path.startsWith('/api/')||path.startsWith('/platform-api/'))){await route.abort();return true;}
  if(path==='/platform-api/v1/rockdev/offline/devices/enroll'){
   const {deviceId}=route.request().postDataJSON(),now=Math.floor(Date.now()/1000),keyId='trail-browser-only';
   const header=Buffer.from(JSON.stringify({alg:'EdDSA',typ:'rockdev-offline-permit+jwt',kid:keyId})).toString('base64url');
   const payload=Buffer.from(JSON.stringify({schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1',iss:'topomare-platform',aud:'rockdev-offline-field',
     sub:actor,deviceId,permitId:randomUUID(),applicationKey:'rockdev',permissions:['rockdev.view','rockdev.curate'],iat:now,exp:now+30*86400})).toString('base64url');
   await json({schemaVersion:1,contract:'topomare.platform.rockdev-offline-permit.v1',keyId,publicKey:publicKey.export({format:'jwk'}),
     token:`${header}.${payload}.${sign(null,Buffer.from(`${header}.${payload}`),privateKey).toString('base64url')}`});return true;
  }
  if(/^\/platform-api\/v1\/rockdev\/offline\/devices\/[^/]+\/status$/.test(path)){await json({revoked:false});return true;}
  if(path==='/api/v16/rockdev/offline/workspace'){
   const {snapshot:_snapshot,...old}=photoBrowserFixture().snapshot.workspace,selectedIds=route.request().postDataJSON().trailIds;
   const state={...old,schemaVersion:15,contract:'topomare.rockdev.offline.v15',fieldProblems:[],drawingBases:[],fieldRevisions:[],
     placeHierarchy:{...old.placeHierarchy,rootPlaceIds:[sectorId],places:[sector]},
     access:{approaches:[],parkings:[],ownerContext:[],sectorPreferences:[],networkReleases:[],currentNetwork:null,snapRadiusMetres:25},
     trails:{selectedIds,records:selectedIds.map(id=>records.get(id))}};
   await json(RockdevOfflineWorkspaceManifestV15Schema.parse({...state,snapshot:{snapshotId:randomUUID(),accountId:actor,stateSha256:createHash('sha256').update(canonicalJson(state)).digest('hex')}}));return true;
  }
  if(path==='/api/v13/rockdev/offline/batches'){
   const batch=RockdevOfflineSyncBatchV12Schema.parse(route.request().postDataJSON());
   if(receipts.has(batch.batchId)){await json({...receipts.get(batch.batchId),replayed:true});return true;}
   const results=batch.operations.map(op=>{const request=trailOperationRequest(op);writes.push(request);
     const record=op.kind==='TRAIL_CREATE'?createTrailRecord(actor,op.trailId,request,at):updateTrailRecord(records.get(op.trailId),actor,op.expectedRevision,op.kind==='TRAIL_RETIRE'?null:request,at);
     records.set(op.trailId,record);return {operationId:op.operationId,status:'APPLIED',recordId:record.trailId,aggregateRevision:record.revision,trailMutation:{mutationId:op.operationId,record}};});
   const receipt=RockdevOfflineSyncReceiptV12Schema.parse({schemaVersion:12,contract:'topomare.rockdev.offline-sync.v12',batchId:batch.batchId,stage:'COMMITTED',replayed:false,acceptedAt:at,results});
   receipts.set(batch.batchId,receipt);await json(receipt);return true;
  }

  if(path==='/api/v1/rockdev/path-segments'){await json([]);return true;}
  if(path==='/api/v3/rockdev/access/network'){await json({network:access.network});return true;}
  if(path==='/api/v3/rockdev/access/networks/trail-fixture/manifest'){await route.fulfill({body:manifestBytes,headers,contentType:'application/json'});return true;}
  if(path==='/api/v3/rockdev/access/networks/trail-fixture/shards/local'){await route.fulfill({body:shardBytes,headers,contentType:'application/json'});return true;}
  if(path==='/api/v4/rockdev/access/approaches'&&method==='POST'){
   const input=ApproachCreateRequestV3Schema.parse(route.request().postDataJSON());access.approaches.push(createApproachRecordV3(actor,input));
   await json({schemaVersion:3,contract:'topomare.rockdev.access.v3',mutationId:input.mutationId,resourceKind:'APPROACH',resourceId:input.approachId,revisions:{identity:1,membership:1},replayed:false});return true;
  }
  if(path==='/api/v2/rockdev/trails'){
   if(method==='GET')await json({records:[...records.values()],nextCursor:null});
   else{const request=TrailCreateRequestSchema.parse(route.request().postDataJSON());writes.push(request);const record=createTrailRecord(actor,request.trailId,request,at);records.set(record.trailId,record);await json({mutationId:request.mutationId,record});}return true;
  }
  if(path.startsWith('/api/v2/rockdev/trails/')){const id=path.split('/').at(-1);if(method==='GET')await json(records.get(id));
   else{const request=TrailUpdateRequestSchema.parse(route.request().postDataJSON());writes.push(request);const record=updateTrailRecord(records.get(id),actor,request.expectedRevision,request,at);records.set(id,record);await json({mutationId:request.mutationId,record});}return true;}
  if(path===`/api/v5/rockdev/places/${sectorId}`){await json(RockdevPlaceDetailV6Schema.parse({schemaVersion:6,contract:'topomare.rockdev.place-detail.v6',place:sector,ancestorChain:[],capabilities:{rename:{transport:'DIRECT'},lifecycle:{transport:'DIRECT'},position:{transport:'DIRECT'},geometry:{transport:'DIRECT'}}}));return true;}
  if(path===`/api/v4/rockdev/places/${sectorId}/access`){await json(access);return true;}
  if(path===`/api/v11/rockdev/places/${sectorId}/events`){await route.fulfill({body:'event: heartbeat\ndata: {"cursor":0}\n\n',contentType:'text/event-stream',headers});return true;}
  if(path===`/api/v11/rockdev/places/${sectorId}/collaboration`){await json({presence:[],activity:[],fields:[]});return true;}
  return false;
 }};
}
export async function runAuthoredTrailsChecks(page,{functional,output,fixture}){
 page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(20000);
 const checkpoint=value=>console.log(JSON.stringify({trailCheck:value}));
 checkpoint('open-offline');await page.getByRole('button',{name:'Offline & Sync',exact:true}).first().click();
 await page.getByRole('button',{name:'Enable offline access',exact:true}).click();
 await page.getByLabel('6–12 digit PIN',{exact:true}).fill('123456');await page.getByLabel('Confirm PIN',{exact:true}).fill('123456');
 await page.getByRole('button',{name:'Encrypt workspace',exact:true}).click();
 await page.getByText('Encrypted workspace unlocked',{exact:true}).waitFor();checkpoint('offline-unlocked');

 await page.getByRole('button',{name:'Draw trail',exact:true}).first().click();
 const panel=page.getByRole('region',{name:'Draw trail',exact:true});await panel.waitFor();
 await panel.getByLabel('Trail name (optional)',{exact:true}).fill('Freehand regression loop');
 await nativeMapSnapshot(page,'maplibre');
 const add=async point=>page.evaluate(([lng,lat])=>{const m=window.__retentionNative.maplibre;m.fire('click',{lngLat:{lng,lat},originalEvent:{target:m.getCanvas()}});},point);
 for(const point of [[-9.15,38.75],[-9.149,38.7504],[-9.1488,38.7497]])await add(point);
 await page.getByRole('button',{name:'Path point 3',exact:true}).waitFor();
 await panel.getByRole('button',{name:'Close loop',exact:true}).click();
 for(const zoom of [18,15,17]){await page.evaluate(z=>window.__retentionNative.maplibre.jumpTo({zoom:z}),zoom);await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-approach-vertex]').count(),3);assert(await panel.isVisible());}
 await page.getByRole('button',{name:'Path point 1',exact:true}).press('ArrowRight');
 await panel.getByRole('button',{name:'Undo',exact:true}).click();await panel.getByRole('button',{name:'Redo',exact:true}).click();
 await panel.getByRole('button',{name:'Save trail',exact:true}).click();
 await page.getByRole('button',{name:'Edit trail',exact:true}).waitFor();assert.equal(fixture.writes.length,1);
 const first=fixture.writes[0];assert.equal(first.geometry.coordinates.length,4);assert.deepEqual(first.geometry.coordinates[0],first.geometry.coordinates.at(-1));
 assert(!('network' in first)&&!('parkingId' in first)&&!('sectorId' in first));
 functional.push('Actual production bundle draws a free trail, moves its first endpoint, closes a loop, survives zoom and saves independently');
 if(process.env.ROCKDEV_TEST_AUTHORED_TRAILS_3D==='1'){
  const select=async name=>{
   await page.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'Development renderer',exact:true})}).locator('.ant-select-selector').click();
   await page.locator('.ant-select-item-option').filter({hasText:new RegExp('^'+name+'$')}).click();
  };
  checkpoint('cesium-trail');await select('Cesium ion');
  await page.waitForFunction(()=>window.__rockdevCesiumDiagnostics?.().phase==='ready',undefined,{timeout:60000});
  await page.getByRole('button',{name:'Edit trail',exact:true}).click();
  await page.locator('[data-map-renderer="cesium-ion"]').getByRole('button',{name:'Path point 1',exact:true}).waitFor();
  await page.locator('[data-map-renderer="cesium-ion"]').getByRole('button',{name:'Path point 1',exact:true}).press('ArrowRight');
  assert(await page.locator('.cesium-trail-preview path').evaluateAll(paths=>paths.some(p=>p.getAttribute('d')?.includes('L'))));
  await page.screenshot({path:join(output,'trail-3d-connected.png')});
  await panel.getByRole('button',{name:'Undo',exact:true}).click();
  await panel.getByRole('button',{name:'Close drawing',exact:true}).click();
  checkpoint('google-trail');await select('Google Maps 3D');
  await page.waitForFunction(()=>{
   const frame=document.querySelector('[data-map-renderer="google-maps"] iframe')?.contentWindow;
   return [...(frame?.document.querySelectorAll('fixture-google-marker')??[])].some(marker=>marker.label==='Freehand regression loop');
  });
  await page.evaluate(()=>{const frame=document.querySelector('[data-map-renderer="google-maps"] iframe').contentWindow;
   [...frame.document.querySelectorAll('fixture-google-marker')].find(marker=>marker.label==='Freehand regression loop').dispatchEvent(new Event('gmp-click'));});
  await page.getByRole('button',{name:'Edit trail',exact:true}).click();
  await page.locator('[data-map-renderer="maplibre"] canvas.maplibregl-canvas').waitFor();
  await page.getByRole('button',{name:'Path point 1',exact:true}).waitFor();
  await panel.getByRole('button',{name:'Close drawing',exact:true}).click();
  const toggle=page.getByRole('switch',{name:'Enable 3D view',exact:true});if(await toggle.isChecked())await toggle.click();
  functional.push('Cesium supports trail vertex editing; mocked Google SDK displays and selects trails and falls back to MapLibre for editing');
 }
 await page.getByRole('button',{name:'Edit trail',exact:true}).click();await panel.getByLabel('Trail notes',{exact:true}).fill('Edited after save');await panel.getByLabel('Trail name (optional)',{exact:true}).fill('');
 await panel.getByRole('button',{name:'Save trail',exact:true}).click();await page.waitForFunction(()=>document.body.textContent.includes('Edited after save'));
 assert.equal(fixture.writes.length,2);assert.equal([...fixture.records.values()][0].revision,2);assert.equal([...fixture.records.values()][0].name,null);
 functional.push('Clearing a trail name saves null and displays an unnamed trail without blocking Save');
 await page.screenshot({path:join(output,'trail-saved.png')});
 const base=new URL(page.url()).origin;await page.goto(`${base}/?view=map&place=${fixture.sectorId}&tab=access&map=-9.15,38.75,17,0`);
 const draw=page.getByRole('button',{name:'Draw approach',exact:true});await draw.waitFor({timeout:30000});await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(button=>button.textContent==='Draw approach'&&!button.disabled));
 await draw.click();await page.getByRole('region',{name:'Draw an approach from parking',exact:true}).waitFor();
 assert.equal(await page.getByText('Add sector access point',{exact:true}).count(),0);
 functional.push('Actual compiled Sector panel exposes Draw approach with parking and no access points');
 await page.screenshot({path:join(output,'draw-approach-restored.png')});
 const approach=page.getByRole('region',{name:'Draw an approach from parking',exact:true});
 await approach.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'Parking',exact:true})}).locator('.ant-select-selector').click();
 await page.getByText('Existing parking without access point',{exact:true}).last().click();
 await nativeMapSnapshot(page,'maplibre');await add([-9.1495,38.75]);
 await page.waitForFunction(()=>!document.body.textContent.includes('Finding the mapped path…'));
 await approach.getByText('Draw new section',{exact:true}).click();
 await add([-9.1495,38.7505]);await approach.getByRole('button',{name:'Save complete path',exact:true}).click();
 await page.getByText('Unnamed approach',{exact:true}).first().waitFor();
 assert.equal(fixture.access.approaches[0].name,null);assert.deepEqual(fixture.access.approaches[0].segments[0].sections.map(v=>v.mode),['FOLLOW','FREE']);
 assert(fixture.access.approaches[0].segments[0].sections[1].path.segmentId);
 functional.push('Unnamed approach follows a mapped path, switches to a new reusable section and saves without a commit step');
 // The full navigation above deliberately resets the in-memory vault key.
 await page.getByRole('button',{name:'Offline & Sync',exact:true}).first().click();
 await page.getByRole('button',{name:'Unlock offline workspace',exact:true}).click();
 await page.getByLabel('6–12 digit PIN',{exact:true}).fill('123456');
 await page.getByRole('button',{name:'Unlock',exact:true}).click();
 await page.getByText('Encrypted workspace unlocked',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Draw trail',exact:true}).first().click();
 await page.getByLabel('Trail name (optional)',{exact:true}).fill('Offline retained trail');await nativeMapSnapshot(page,'maplibre');
 for(const point of [[-9.15,38.75],[-9.149,38.7504]])await add(point);
 await page.getByText('Draft saved on this device',{exact:true}).waitFor();
 checkpoint('draft-retained');fixture.control.offline=true;
 await page.evaluate(()=>{localStorage.setItem('trail-test-offline','true');window.dispatchEvent(new Event('offline'));});
 checkpoint('reload-offline');await page.reload();checkpoint('offline-page-loaded');await page.getByLabel('Offline PIN',{exact:true}).fill('123456');
 await page.getByRole('button',{name:'Unlock RockDev',exact:true}).click();
 checkpoint('unlock-sent');await page.getByRole('button',{name:'Resume drawing',exact:true}).first().click();checkpoint('drawing-resumed');
 await page.getByRole('button',{name:'Save on this device',exact:true}).click();
 await page.getByRole('button',{name:'Edit trail',exact:true}).waitFor();
 assert(![...fixture.records.values()].some(r=>r.name==='Offline retained trail'));
 checkpoint('queued-local');fixture.control.offline=false;
 await page.evaluate(()=>{localStorage.removeItem('trail-test-offline');window.dispatchEvent(new Event('online'));});
 checkpoint('open-offline');await page.getByRole('button',{name:'Offline & Sync',exact:true}).first().click();
 checkpoint('syncing');await page.getByRole('button',{name:'Sync Rockdev drafts',exact:true}).click();
 await page.waitForFunction(()=>document.body.textContent.includes('Synchronization finished.'));
 assert([...fixture.records.values()].some(r=>r.name==='Offline retained trail'));
 functional.push('Encrypted drawing survives offline reload and unlock, queues locally, then syncs without approach evidence');
 checkpoint('gpx-import');await page.getByRole('button',{name:'Draw trail',exact:true}).first().click();
 await page.getByText('GPS recording and GPX',{exact:true}).click();
 await page.getByText('I recorded the imported track with GPS and may contribute its geometry.',{exact:true}).click();
 const gpx='<gpx version="1.1"><trk><trkseg><trkpt lat="38.75" lon="-9.15"><time>2026-10-17T10:00:00Z</time></trkpt><trkpt lat="38.7501" lon="-9.1499"><time>2026-10-17T10:00:05Z</time></trkpt><trkpt lat="38.76" lon="-9.14"><time>2026-10-17T10:10:00Z</time></trkpt></trkseg></trk></gpx>';
 await page.getByLabel('Import GPX',{exact:true}).setInputFiles({name:'synthetic-own-track.gpx',mimeType:'application/gpx+xml',buffer:Buffer.from(gpx)});
 await page.getByText('FINISHED · 3 recorded points',{exact:true}).waitFor();
 await page.getByRole('button',{name:'Use selected recorded section',exact:true}).click();
 await page.getByRole('button',{name:'Save trail',exact:true}).click();
 await page.getByRole('button',{name:'Edit trail',exact:true}).waitFor();
 const imported=fixture.writes.at(-1);assert.equal(imported.name,null);assert.equal(imported.geometry.coordinates.length,2);
 assert.equal(imported.sections[0].path.evidence.method,'GPX');assert.equal(imported.sections[0].path.sources[0].sourceId,'own-gps');
 functional.push('GPX import retains a timestamp gap and saves only the selected continuous segment with its evidence');


}

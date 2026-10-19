import assert from 'node:assert/strict';
import {join} from 'node:path';
import {randomUUID,createHash,generateKeyPairSync,sign} from 'node:crypto';
import {photoBrowserFixture} from '../../apps/rockdev-web/test/offline-photo-browser-fixture.ts';
import {canonicalJson,RockdevOfflineWorkspaceManifestV15Schema,RockdevOfflineSyncBatchV12Schema,RockdevOfflineSyncReceiptV12Schema,trailOperationRequest,PathNetworkEditSchema,PathNetworkSectionSchema,defaultPathTopology} from '@topomare/rockdev-contracts';
import {ApproachCreateRequestV3Schema,createApproachRecordV3,RockdevPlaceV5Schema,RockdevPlaceDetailV6Schema,RockdevAccessPlaceResponseV3Schema,TrailCreateRequestSchema,TrailUpdateRequestSchema,TrailMergeRequestSchema,TrailRecordSchema,createTrailRecord,updateTrailRecord,trailFields,trailGeometryFromSections} from '@topomare/rockdev-contracts';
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
 const records=new Map(),writes=[],receipts=new Map(),control={offline:false},network=new Map(),networkEdits=[],automaticNames=new Map();
 const nameRecord=(record,kind)=>{if(!record.name){const key=kind+':'+(record.trailId??record.approachId);
  if(!automaticNames.has(key))automaticNames.set(key,(kind==='trail'?'Sesimbra':sector.name)+' '+kind+' '+([...automaticNames.keys()].filter(k=>k.startsWith(kind+':')).length+1));
  record.name=automaticNames.get(key);}return record;};
 const retain=record=>{for(const section of record.sections??[])if(section.mode==='FREE'&&section.path&&!section.traversal){
  const saved=network.get(section.path.segmentId);if(saved&&saved.metadata.revision>=section.path.revision)continue;
  network.set(section.path.segmentId,PathNetworkSectionSchema.parse({metadata:section.path,coordinates:section.coordinates,topology:section.topology??defaultPathTopology(section.path.segmentId,section.coordinates),sha256:'a'.repeat(64),actorUserId:actor,createdAt:at}));
 }};
 const {privateKey,publicKey}=generateKeyPairSync('ed25519');
 const fixture={merges:[]};
 return Object.assign(fixture,{sectorId,records,writes,control,access,network,networkEdits,async route(route,headers){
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
  if(path==='/api/v17/rockdev/offline/workspace'){
   const {snapshot:_snapshot,...old}=photoBrowserFixture().snapshot.workspace,selectedIds=route.request().postDataJSON().trailIds;
   const state={...old,schemaVersion:15,contract:'topomare.rockdev.offline.v15',fieldProblems:[],drawingBases:[],fieldRevisions:[],
     placeHierarchy:{...old.placeHierarchy,rootPlaceIds:[sectorId],places:[sector]},
     access:{approaches:[],parkings:[],ownerContext:[],sectorPreferences:[],networkReleases:[],currentNetwork:null,snapRadiusMetres:25},
     trails:{selectedIds,records:selectedIds.map(id=>records.get(id))}};
   await json(RockdevOfflineWorkspaceManifestV15Schema.parse({...state,snapshot:{snapshotId:randomUUID(),accountId:actor,stateSha256:createHash('sha256').update(canonicalJson(state)).digest('hex')}}));return true;
  }
  if(path==='/api/v14/rockdev/offline/batches'){
   const batch=RockdevOfflineSyncBatchV12Schema.parse(route.request().postDataJSON());
   if(receipts.has(batch.batchId)){await json({...receipts.get(batch.batchId),replayed:true});return true;}
   const results=batch.operations.map(op=>{const request=trailOperationRequest(op);writes.push(request);
     const record=op.kind==='TRAIL_CREATE'?createTrailRecord(actor,op.trailId,request,at):updateTrailRecord(records.get(op.trailId),actor,op.expectedRevision,op.kind==='TRAIL_RETIRE'?null:request,at);
     nameRecord(record,'trail');records.set(op.trailId,record);return {operationId:op.operationId,status:'APPLIED',recordId:record.trailId,aggregateRevision:record.revision,trailMutation:{mutationId:op.operationId,record}};});
   const receipt=RockdevOfflineSyncReceiptV12Schema.parse({schemaVersion:12,contract:'topomare.rockdev.offline-sync.v12',batchId:batch.batchId,stage:'COMMITTED',replayed:false,acceptedAt:at,results});
   receipts.set(batch.batchId,receipt);await json(receipt);return true;
  }

  if(path==='/api/v1/rockdev/path-network'){for(const record of records.values())retain(record);await json({sections:[...network.values()],nextCursor:null});return true;}
  if(path==='/api/v1/rockdev/path-network/edits'){
   const edit=PathNetworkEditSchema.parse(route.request().postDataJSON());networkEdits.push(edit);
   const sections=edit.upserts.map(value=>{assert.equal(network.get(value.metadata.segmentId)?.metadata.revision??0,value.expectedRevision);
    const section=PathNetworkSectionSchema.parse({metadata:value.metadata,coordinates:value.coordinates,topology:value.topology,sha256:'b'.repeat(64),actorUserId:actor,createdAt:at});network.set(section.metadata.segmentId,section);return section;});
   await json({mutationId:edit.mutationId,sections});return true;
  }
  if(path==='/api/v1/rockdev/path-segments'){await json([]);return true;}
  if(path==='/api/v3/rockdev/access/network'){await json({network:access.network});return true;}
  if(path==='/api/v3/rockdev/access/networks/trail-fixture/manifest'){await route.fulfill({body:manifestBytes,headers,contentType:'application/json'});return true;}
  if(path==='/api/v3/rockdev/access/networks/trail-fixture/shards/local'){await route.fulfill({body:shardBytes,headers,contentType:'application/json'});return true;}
  if(path==='/api/v5/rockdev/access/approaches'&&method==='POST'){
   const input=ApproachCreateRequestV3Schema.parse(route.request().postDataJSON());access.approaches.push(nameRecord(createApproachRecordV3(actor,input),'approach'));
   await json({schemaVersion:3,contract:'topomare.rockdev.access.v3',mutationId:input.mutationId,resourceKind:'APPROACH',resourceId:input.approachId,revisions:{identity:1,membership:1},replayed:false});return true;
  }
  if(path==='/api/v3/rockdev/trails'){
   if(method==='GET')await json({records:[...records.values()],nextCursor:null});
   else{const request=TrailCreateRequestSchema.parse(route.request().postDataJSON());writes.push(request);const record=createTrailRecord(actor,request.trailId,request,at);nameRecord(record,'trail');records.set(record.trailId,record);await json({mutationId:request.mutationId,record});}return true;
  }
  if(path==='/api/v3/rockdev/trails/merge'&&method==='POST'){
   // Synthetic merge: the real junction insertion and connectivity rules are covered by the PostGIS tests.
   const request=TrailMergeRequestSchema.parse(route.request().postDataJSON()),[target,...others]=request.trails.map(t=>records.get(t.trailId));
   const sections=[target,...others].flatMap(r=>r.sections??[]);
   const retired=others.map(r=>TrailRecordSchema.parse({...updateTrailRecord(r,actor,r.revision,null,at),mergedInto:target.trailId}));
   const record=updateTrailRecord(target,actor,target.revision,{...trailFields(target),sections,geometry:trailGeometryFromSections(sections)},at);
   for(const r of [record,...retired])records.set(r.trailId,r);fixture.merges.push(request);
   await json({mutationId:request.mutationId,record,retired});return true;
  }
  if(path.startsWith('/api/v3/rockdev/trails/')){const id=path.split('/').at(-1);if(method==='GET')await json(records.get(id));
   else{const request=TrailUpdateRequestSchema.parse(route.request().postDataJSON());writes.push(request);const record=updateTrailRecord(records.get(id),actor,request.expectedRevision,request,at);nameRecord(record,'trail');records.set(id,record);await json({mutationId:request.mutationId,record});}return true;}
  if(path===`/api/v5/rockdev/places/${sectorId}`){await json(RockdevPlaceDetailV6Schema.parse({schemaVersion:6,contract:'topomare.rockdev.place-detail.v6',place:sector,ancestorChain:[],capabilities:{rename:{transport:'DIRECT'},lifecycle:{transport:'DIRECT'},position:{transport:'DIRECT'},geometry:{transport:'DIRECT'}}}));return true;}
  if(path===`/api/v5/rockdev/places/${sectorId}/access`){await json(access);return true;}
  if(path===`/api/v11/rockdev/places/${sectorId}/events`){await route.fulfill({body:'event: heartbeat\ndata: {"cursor":0}\n\n',contentType:'text/event-stream',headers});return true;}
  if(path===`/api/v11/rockdev/places/${sectorId}/collaboration`){await json({presence:[],activity:[],fields:[]});return true;}
  return false;
 }});
}
export async function runAuthoredTrailsChecks(page,{functional,output,fixture}){
 page.setDefaultTimeout(20000);page.setDefaultNavigationTimeout(20000);
 const checkpoint=value=>console.log(JSON.stringify({trailCheck:value}));
 // Desktop destinations live in the left drawer behind the menu button.
 const destination=async name=>{const toggle=page.locator('.workspace-menu-toggle');
  if(await toggle.isVisible()&&await toggle.getAttribute('aria-expanded')==='false')await toggle.click();
  await page.locator('.workspace-task-rail button[data-destination]').filter({hasText:new RegExp('^'+name+'$')}).click();};
 const openTrails=async()=>{await destination('Paths');await page.locator('.ant-segmented-item-label').filter({hasText:/^Trails$/}).click();await page.getByRole('button',{name:'Draw trail',exact:true}).first().click();};
 checkpoint('open-offline');await destination('Offline');
 await page.getByRole('button',{name:'Enable offline access',exact:true}).click();
 await page.getByLabel('6–12 digit PIN',{exact:true}).fill('123456');await page.getByLabel('Confirm PIN',{exact:true}).fill('123456');
 await page.getByRole('button',{name:'Encrypt workspace',exact:true}).click();
 await page.getByRole('button',{name:'Lock',exact:true}).waitFor();checkpoint('offline-unlocked');

 await openTrails();
 const panel=page.getByRole('region',{name:'Paths',exact:true});await panel.waitFor();
 await panel.getByLabel('Trail name (optional)',{exact:true}).fill('Freehand regression loop');
 await nativeMapSnapshot(page,'maplibre');
 const add=async point=>page.evaluate(([lng,lat])=>{const m=window.__retentionNative.maplibre;m.fire('click',{lngLat:{lng,lat},originalEvent:{target:m.getCanvas()}});},point);
 // Starting a new trail on an existing one asks whether it is a branch; these drawings are separate trails.
 const maybeNewTrail=async()=>{const prompt=page.getByRole('dialog').filter({hasText:/Branch of/});
  if(await prompt.waitFor({timeout:3000}).then(()=>true,()=>false)){await prompt.getByRole('button',{name:'New trail',exact:true}).click();await prompt.waitFor({state:'hidden'});}};
 const newTrailNotBranch=async()=>{const prompt=page.getByRole('dialog').filter({hasText:/Branch of/});await prompt.waitFor({timeout:5000});await prompt.getByRole('button',{name:'New trail',exact:true}).click();await prompt.waitFor({state:'hidden'});};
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
 assert.equal(fixture.writes.length,2);assert.equal([...fixture.records.values()][0].revision,2);assert.equal([...fixture.records.values()][0].name,'Sesimbra trail 1');
 functional.push('Clearing a trail name receives a stable locality name and number without blocking Save');
 // The trail card lists what OpenStreetMap still needs for each section and offers the contribution.
 await panel.locator('.trail-osm-section .ant-collapse-header').click();
 await panel.locator('.trail-osm-checklist li').first().waitFor();
 assert.match(await panel.locator('.trail-osm-checklist').innerText(),/Section 1[\s\S]*details missing/);
 assert(await panel.getByRole('button',{name:'Contribute to OpenStreetMap',exact:true}).isEnabled());
 functional.push('Trail card shows its OpenStreetMap status and a per-section checklist of missing details with a contribution action');
 // A second trail drawn from the middle of the first, kept separate, then joined into one branching trail.
 await page.getByRole('button',{name:'Draw trail',exact:true}).first().click();
 await panel.getByLabel('Trail name (optional)',{exact:true}).fill('Touching side path');
 await add([-9.14889,38.75005]);await newTrailNotBranch();await add([-9.1478,38.7501]);
 await panel.getByRole('button',{name:'Save trail',exact:true}).click();await page.getByRole('button',{name:'Edit trail',exact:true}).waitFor();
 const side=[...fixture.records.values()].find(r=>r.name==='Touching side path');assert(side);
 await panel.getByRole('button',{name:'Join with…',exact:true}).click();
 await panel.locator('.trail-join-choice').getByText(/Sesimbra trail 1/).click();
 await panel.getByRole('button',{name:'Join 2 trails',exact:true}).click();
 await page.getByText('Trails joined.',{exact:true}).waitFor();
 assert.equal(fixture.merges.length,1);assert.deepEqual(fixture.merges[0].trails.map(t=>t.trailId)[0],side.trailId);
 assert.equal(fixture.records.get(side.trailId).geometry.type,'MultiLineString');
 assert(await panel.getByText(/2 branches/).first().isVisible());
 await page.screenshot({path:join(output,'trails-joined.png')});
 functional.push('A trail drawn from the middle of another asks whether it is a branch, and touching trails join into one branching trail');
 await page.screenshot({path:join(output,'trail-saved.png')});
 const base=new URL(page.url()).origin;await page.goto(`${base}/?view=map&place=${fixture.sectorId}&tab=access&map=-9.15,38.75,17,0`);
 await page.getByRole('button',{name:'Open approaches in Paths',exact:true}).click();
 const draw=page.getByRole('button',{name:'Draw approach',exact:true});await draw.waitFor({timeout:30000});await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(button=>button.textContent==='Draw approach'&&!button.disabled));
 await draw.click();await page.getByRole('region',{name:'Draw an approach to this sector',exact:true}).waitFor();
 assert.equal(await page.getByText('Add sector access point',{exact:true}).count(),0);
 functional.push('Actual compiled Sector panel exposes Draw approach with parking and no access points');
 await page.screenshot({path:join(output,'draw-approach-restored.png')});
 const approach=page.getByRole('region',{name:'Draw an approach to this sector',exact:true});
 await approach.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'Parking attachment (optional)',exact:true})}).locator('.ant-select-selector').click();
 await page.getByText('Existing parking without access point',{exact:true}).last().click();
 await nativeMapSnapshot(page,'maplibre');await add([-9.1495,38.75]);
 await page.waitForFunction(()=>!document.body.textContent.includes('Finding the mapped path…'));
 await add([-9.149,38.7505]);await approach.getByRole('button',{name:'Save complete path',exact:true}).click();
 await page.getByText('Independent trail fixture Sector approach 1',{exact:true}).first().waitFor();
 assert.equal(fixture.access.approaches[0].name,'Independent trail fixture Sector approach 1');assert.deepEqual(fixture.access.approaches[0].segments[0].sections.map(v=>v.mode),['FOLLOW','FREE']);
 assert(fixture.access.approaches[0].segments[0].sections[1].path.segmentId);
 await page.getByRole('button',{name:'Parking: Existing parking without access point',exact:true}).locator('.approach-parking-label').waitFor();
 await page.waitForFunction(async()=>{const m=window.__retentionNative.maplibre,s=m.getSource('rockdev-access-overlay');return Boolean(m.getLayer('rockdev-access-path-labels')&&s&&(await s.getData()).features.some(f=>f.properties.label==='Independent trail fixture Sector approach 1'));});
 await page.screenshot({path:join(output,'approach-parking-labels.png')});
 functional.push('Rendered approach has a map label and parking displays a permanent visible name');
 functional.push('Automatically named approach follows a mapped path, switches to a new reusable section and saves without a commit step');
 // The full navigation above deliberately resets the in-memory vault key.
 await destination('Offline');
 await page.getByRole('button',{name:'Unlock offline workspace',exact:true}).click();
 await page.getByLabel('6–12 digit PIN',{exact:true}).fill('123456');
 await page.getByRole('button',{name:'Unlock',exact:true}).click();
 await page.getByRole('button',{name:'Lock',exact:true}).waitFor();
 await openTrails();
 await page.getByLabel('Trail name (optional)',{exact:true}).fill('Offline retained trail');await nativeMapSnapshot(page,'maplibre');
 await add([-9.15,38.75]);await newTrailNotBranch();await add([-9.149,38.7504]);
 // Each point is classified (existing path or new) before it joins the drawing.
 await page.getByRole('button',{name:'Path point 2',exact:true}).waitFor();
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
 checkpoint('open-offline');await destination('Offline');
 checkpoint('syncing');// Reconnecting synchronizes queued work automatically; Sync now is only needed when work is still waiting.
 const syncNow=page.getByRole('button',{name:'Sync now',exact:true});await syncNow.waitFor();if(await syncNow.isEnabled())await syncNow.click();
 for(let i=0;i<60&&![...fixture.records.values()].some(r=>r.name==='Offline retained trail');i++)await page.waitForTimeout(500);
 assert([...fixture.records.values()].some(r=>r.name==='Offline retained trail'));
 functional.push('Encrypted drawing survives offline reload and unlock, queues locally, then syncs without approach evidence');
 checkpoint('gpx-import');await openTrails();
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
 checkpoint('interior-junction');await openTrails();await nativeMapSnapshot(page,'maplibre');
 const existing=[...fixture.records.values()][0].sections[0],a=existing.coordinates[0],b=existing.coordinates[1],near=[(a[0]+b[0])/2+.00002,(a[1]+b[1])/2+.00001];
 await add([near[0]-.0001,near[1]+.0001]);await maybeNewTrail();await add(near);await page.getByRole('button',{name:'Path point 2',exact:true}).waitFor();
 await panel.getByText('Connect to or follow an existing path',{exact:true}).click();
 await panel.getByRole('button',{name:'Find nearby shared paths',exact:true}).click();
 const pathSelect=panel.locator('.ant-select').filter({has:page.getByRole('combobox',{name:'Shared trail section',exact:true})});
 await pathSelect.locator('.ant-select-selector').click();await page.locator('.ant-select-item-option').filter({hasText:existing.path.segmentId.slice(0,8)}).click();
 await panel.getByRole('button',{name:'Join drawing at the nearest point on this path',exact:true}).click();
 await page.waitForFunction(()=>document.body.textContent.includes('Entry point'));
 await page.waitForTimeout(500);assert.equal(fixture.networkEdits.length,1);
 const joined=fixture.network.get(existing.path.segmentId);assert.equal(joined.coordinates.length,existing.coordinates.length+1);
 const newNode=joined.topology.nodeIds.find(node=>!existing.topology.nodeIds.includes(node));assert(newNode);
 await panel.getByRole('button',{name:'Save trail',exact:true}).click();await panel.getByRole('button',{name:'Edit trail',exact:true}).waitFor();
 const branch=fixture.writes.at(-1).sections[0];assert.equal(branch.topology.nodeIds.at(-1),newNode);
 assert.deepEqual(branch.coordinates.at(-1),joined.coordinates[joined.topology.nodeIds.indexOf(newNode)]);
 functional.push('A branch joins between existing trail vertices using a shared junction identity and exact coordinates');
 await page.screenshot({path:join(output,'interior-junction-saved.png')});
 checkpoint('discard-drawing');await page.evaluate(()=>{window.__trailDiscardClicks=[];document.addEventListener('click',event=>window.__trailDiscardClicks.push({text:event.target?.closest('button')?.textContent,x:event.clientX,y:event.clientY,time:Date.now()}),true);});await openTrails();await nativeMapSnapshot(page,'maplibre');
 await add([-9.15,38.75]);await maybeNewTrail();await add([-9.149,38.7504]);await page.getByRole('button',{name:'Path point 2',exact:true}).waitFor();await page.getByText('Draft saved on this device',{exact:true}).waitFor();
 await panel.getByRole('button',{name:'Discard drawing',exact:true}).click();
 const confirm=page.getByRole('dialog');await confirm.waitFor();await confirm.getByRole('button',{name:'Keep drawing',exact:true}).click();await confirm.waitFor({state:'hidden'});
 assert(await panel.getByRole('button',{name:'Save trail',exact:true}).isVisible());
 await panel.getByRole('button',{name:'Discard drawing',exact:true}).click();await confirm.getByRole('button',{name:'Discard drawing',exact:true}).click();
 await panel.getByRole('button',{name:'Draw trail',exact:true}).waitFor();await page.evaluate(()=>window.__trailDiscardClicks).then(events=>import('node:fs/promises').then(fs=>fs.writeFile(join(output,'discard-clicks.json'),JSON.stringify(events)+'\n')));
 await panel.getByRole('button',{name:'Draw trail',exact:true}).waitFor();assert.equal(await panel.getByRole('button',{name:'Resume drawing',exact:true}).count(),0);
 await page.reload({waitUntil:'domcontentloaded'});await page.locator('canvas.maplibregl-canvas').waitFor();
 await destination('Offline');await page.getByRole('button',{name:'Unlock offline workspace',exact:true}).click();
 await page.getByLabel('6–12 digit PIN',{exact:true}).fill('123456');await page.getByRole('button',{name:'Unlock',exact:true}).click();await page.getByRole('button',{name:'Lock',exact:true}).waitFor();
 await destination('Paths');await page.locator('.ant-segmented-item-label').filter({hasText:/^Trails$/}).click();await page.waitForTimeout(2000);
 await panel.getByRole('button',{name:'Draw trail',exact:true}).waitFor();assert.equal(await panel.getByRole('button',{name:'Resume drawing',exact:true}).count(),0);
 await page.screenshot({path:join(output,'discard-after-confirm.png')});
 functional.push('Discard cancellation retains the drawing; immediate reload after editor clearance preserves encrypted deletion through PIN unlock');
}

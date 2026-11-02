import {isolatedDatabaseUrl} from '../lib/backend-integration.mjs';
import './path-osm-postgres.js';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import * as C from '@topomare/rockdev-contracts';
import {PathNetworkService} from '../../services/api/src/rockdev/path-network-service.js';
import {RockdevTrailService} from '../../services/api/src/rockdev/trail-service.js';
import {RockdevSharedApproachServiceV3} from '../../services/api/src/rockdev/shared-approach-service-v3.js';
import {ApproachNetworkService} from '../../services/api/src/rockdev/approach-network-service.js';
import {OsmClient} from '../../services/api/src/rockdev/osm-client.js';
import {OsmPathBundleService} from '../../services/api/src/rockdev/osm-path-bundle-service.js';
import {pathPromotionStates,decorateTrailPromotion,trailFullyPromoted} from '../../services/api/src/rockdev/path-promotion-service.js';
import {assertNotOsmOwned} from '../../services/api/src/rockdev/path-section-service.js';
import {OsmObjectEditService} from '../../services/api/src/rockdev/osm-object-edit-service.js';
import {listOsmContributions} from '../../services/api/src/rockdev/osm-contribution-list.js';
const url=isolatedDatabaseUrl().href;
const pool=new pg.Pool({connectionString:url,max:6});
try{
 const actor=randomUUID(),sector=randomUUID(),parking=randomUUID(),approachId=randomUUID(),pathId=randomUUID(),componentId=randomUUID(),trailId=randomUUID(),id=randomUUID(),at=new Date().toISOString();
 const coordinates:C.ApproachCoordinate[]=[[-9,38],[-8.9997,38.0003],[-8.9994,38.0006],[-8.999,38.001]];
 await pool.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'path-network-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),actor]);
 await pool.query(`INSERT INTO rockdev.development_place_containers(id,kind,depth,name,lifecycle,label_point,footprint,footprint_mode,grouping_mode,source_kind,created_by)
  VALUES($1,'SECTOR',0,'Path fixture sector','DEVELOPMENT_STARTED',ST_SetSRID(ST_Point(-8.995,38.005),4326),ST_MakeEnvelope(-8.999,38,-8.99,38.01,4326),'AUTOMATIC','AUTOMATIC','DIRECT',$2)`,[sector,actor]);
 await pool.query(`INSERT INTO rockdev.access_parkings(id,name,location,provenance,created_by) VALUES($1,'Path fixture parking',ST_SetSRID(ST_Point(-9,38),4326),'{"source":"MANUAL"}',$2)`,[parking,actor]);
 await pool.query('INSERT INTO rockdev.access_parking_place_links(parking_id,place_id,linked_by) VALUES($1,$2,$3)',[parking,sector,actor]);
 await pool.query('UPDATE rockdev.shared_approach_runtime_state SET enabled=true,activated_at=clock_timestamp(),read_contract_version=3,write_contract_version=3 WHERE singleton');
 const metadata:C.PathSectionMetadata={schemaVersion:1,segmentId:id,revision:1,classification:'PHYSICAL_PATH',sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:at}],evidence:{method:'GPS',surveyedAt:at.slice(0,10),observerUserId:actor,notes:'',photoIds:[]},attributes:{highway:'path',sacScale:'hiking'},derivedFrom:[]};
 const section:C.ApproachSection={mode:'FREE',coordinates,path:metadata,topology:C.defaultPathTopology(id,coordinates)};
 const trails=new RockdevTrailService(pool),approaches=new RockdevSharedApproachServiceV3(pool,new ApproachNetworkService(pool,'/tmp/unused-path-fixture'));
 const common=()=>({mutationId:randomUUID(),observedAt:at});
 const snapshot='automatic-name-fixture-'+randomUUID();
 await pool.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
  VALUES($1,'https://example.invalid/fixture',$2,clock_timestamp(),'fixture','Synthetic test only','{}',1,true)`,[snapshot,'a'.repeat(64)]);
 await pool.query(`INSERT INTO rockdev.geographic_search_entries(snapshot_id,feature_id,name,normalized_name,search_text,category,territory,location)
  VALUES($1,'fixture-sesimbra','Sesimbra fixture','sesimbra fixture','sesimbra fixture','town','MAINLAND',ST_SetSRID(ST_Point(-9,38),4326))`,[snapshot]);
 await trails.create(actor,{...common(),trailId,notes:'Keep this trail history',difficulty:null,geometry:{type:'LineString',coordinates},sections:[section]});
 assert.equal((await trails.get(trailId)).name,'Sesimbra fixture trail 1');
 const create={...common(),approachId,name:null,parkingId:null,segments:[{segmentId:componentId,sections:[section]}],paths:[{pathId,segmentIds:[componentId],notes:'Keep approach notes',characteristics:[]}],owners:[{sectorId:sector,pathId}]};
 await approaches.create(actor,create);
 let access=await approaches.forPlace(actor,sector),approach=access.approaches.find(a=>a.approachId===approachId)!;
 assert.equal(approach.name,'Path fixture sector approach 1');
 // Presentation stops where the path first reaches the sector, and follows the sector border when it moves.
 const arrivalAt=async()=>(await approaches.forPlace(actor,sector)).approaches.find(a=>a.approachId===approachId)!.paths[0]!.sectorBindings!.find(b=>b.sectorId===sector)!;
 let binding=await arrivalAt();assert.equal(binding.status,'BOUND');
 assert(Math.abs(binding.coordinate[0]+8.999)<1e-9&&Math.abs(binding.coordinate[1]-38.001)<1e-9,'Arrival must be the border point');
 await pool.query('UPDATE rockdev.development_place_containers SET footprint=ST_MakeEnvelope(-8.9996,38,-8.99,38.01,4326),aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1',[sector]);
 binding=await arrivalAt();assert.equal(binding.status,'BOUND');
 assert(Math.abs(binding.coordinate[0]+8.9996)<1e-9&&Math.abs(binding.coordinate[1]-38.0004)<1e-9,'Arrival must move to the grown border: '+JSON.stringify(binding.coordinate));
 await pool.query('UPDATE rockdev.development_place_containers SET footprint=ST_MakeEnvelope(-8.999,38,-8.99,38.01,4326),aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1',[sector]);
 const exposureReview={...common(),selectedSectorIds:[sector],ownerContext:access.ownerContext,
   exposure:{expectedRevision:approach.paths[0]!.characteristicsRevision,expectedGeometryRevision:approach.paths[0]!.geometryRevision,value:'MODERATE' as const}};
 const exposureSaved=await approaches.path(actor,approachId,pathId,exposureReview);
 assert.deepEqual(await approaches.path(actor,approachId,pathId,exposureReview),{...exposureSaved,replayed:true});
 const exposureBefore=(await approaches.forPlace(actor,sector)).approaches.find(a=>a.approachId===approachId)!.paths[0]!.exposure!;
 assert.deepEqual(exposureBefore,{rating:'MODERATE',geometryRevision:1,observedAt:at,actorUserId:actor});
 await assert.rejects(approaches.path(actor,approachId,pathId,{...exposureReview,mutationId:randomUUID()}),/changed/);
 const parkingIds:string[]=[randomUUID(),randomUUID()];
 await Promise.all(parkingIds.map(parkingId=>approaches.createParking(actor,C.RockdevParkingCreateRequestV3Schema.parse({
  ...common(),parkingId,name:' ',placeIds:[sector],location:{type:'Point',coordinates:coordinates[0]},provenance:{source:'MANUAL'}}))));
 const names=(await approaches.forPlace(actor,sector)).parkings.filter(p=>parkingIds.includes(p.parkingId)).map(p=>p.name).sort();
 assert.deepEqual(names,['Path fixture sector parking 1','Path fixture sector parking 2']);
 const generated=(await approaches.forPlace(actor,sector)).parkings.find(p=>p.parkingId===parkingIds[0])!;
 const clearParking={...common(),expectedRevision:1,ownerContext:[],name:null,placeIds:[sector],location:generated.location,provenance:generated.provenance};
 const cleared=await approaches.updateParking(actor,generated.parkingId,clearParking);
 assert.deepEqual(await approaches.updateParking(actor,generated.parkingId,clearParking),{...cleared,replayed:true});
 assert.equal((await approaches.forPlace(actor,sector)).parkings.find(p=>p.parkingId===generated.parkingId)!.name,generated.name);
 const numbered=await Promise.all(Array.from({length:4},()=>pool.query(`SELECT rockdev.automatic_path_name('TRAIL',$1,'{}',ST_SetSRID(ST_Point(-9,38),4326)) name`,[randomUUID()])));
 assert.equal(new Set(numbered.map(r=>r.rows[0].name)).size,4);
 assert(numbered.every(r=>r.rows[0].name.startsWith('Sesimbra fixture trail ')));
 const api=await pool.connect();try{await api.query('BEGIN');await api.query('SET LOCAL ROLE rockdev_api');
  assert.equal((await api.query(`SELECT rockdev.automatic_path_name('APPROACH',$1,$2,NULL) name`,[approachId,[sector]])).rows[0].name,approach.name);
  assert.match((await api.query(`SELECT rockdev.automatic_path_name('TRAIL',$1,'{}',ST_SetSRID(ST_Point(-9,38),4326)) name`,[randomUUID()])).rows[0].name,/^Sesimbra fixture trail [1-9][0-9]*$/);
 }finally{await api.query('ROLLBACK');api.release();}
 await approaches.identity(actor,approachId,{...common(),expectedIdentityRevision:1,name:'Survey route',ownerContext:access.ownerContext});
 await approaches.identity(actor,approachId,{...common(),expectedIdentityRevision:2,name:null,ownerContext:access.ownerContext});
 access=await approaches.forPlace(actor,sector);approach=access.approaches.find(a=>a.approachId===approachId)!;
 assert.equal(approach.name,'Path fixture sector approach 1');assert.equal(approach.identityRevision,3);
 assert.equal(approach.parkingId,null);assert.equal(approach.paths[0]!.sectorBindings![0]!.status,'BOUND');
 const invalid={...create,...common(),approachId:randomUUID(),segments:[{segmentId:componentId,sections:[{mode:'FREE' as const,coordinates:coordinates.slice(0,3)}]}]};
 await assert.rejects(approaches.create(actor,invalid),/owning sector or on its boundary/);
 await approaches.identity(actor,approachId,{...common(),expectedIdentityRevision:approach.identityRevision,parkingId:parking,ownerContext:access.ownerContext.filter(c=>c.approachId===approachId)});
 let uploads=0,loseAck=true;
 const fetcher:typeof fetch=async input=>{const path=new URL(String(input)).pathname;
  if(path.endsWith('/map.json'))return new Response('{"elements":[]}');
  if(path.endsWith('/changeset/create'))return new Response('901');
  if(path.endsWith('/upload')){uploads++;if(loseAck)throw Error('Lost fixture acknowledgement');throw Error('Unexpected replay');}
  if(path.endsWith('/download'))return new Response('<osmChange><create>'+coordinates.map((p,i)=>`<node id="${201+i}" version="1" lon="${p[0]}" lat="${p[1]}"/>`).join('')+'<way id="210" version="1"><nd ref="201"/><nd ref="202"/><nd ref="203"/><tag k="highway" v="path"/><tag k="sac_scale" v="hiking"/></way><way id="211" version="1"><nd ref="203"/><nd ref="204"/><tag k="highway" v="path"/><tag k="sac_scale" v="mountain_hiking"/></way></create></osmChange>');
  if(path.endsWith('/close'))return new Response('');throw Error('Unexpected fixture path '+path);
 };
 const client=new OsmClient('https://master.apis.dev.openstreetmap.org',fetcher),network=new PathNetworkService(pool,client);
 const original=await network.get(id),split=C.splitPathSection(original,2,randomUUID());split.upserts[1]!.metadata.attributes.sacScale='mountain_hiking';
 const result=await network.edit(actor,split);assert.deepEqual(await network.edit(actor,split),result);
 const updated=await trails.get(trailId);assert.equal(updated.revision,2);assert.equal(updated.sections!.length,2);assert.equal(updated.difficulty,'T2');assert.equal(updated.notes,'Keep this trail history');
 access=await approaches.forPlace(actor,sector);approach=access.approaches.find(a=>a.approachId===approachId)!;
 assert.equal(approach.parkingId,parking);assert.equal(approach.segments[0]!.sections.length,2);assert.equal(approach.paths[0]!.notes,'Keep approach notes');assert.deepEqual(approach.paths[0]!.coordinates,coordinates);
 assert.deepEqual(approach.paths[0]!.exposure,exposureBefore);
 assert.notEqual(approach.paths[0]!.exposure!.geometryRevision,approach.paths[0]!.geometryRevision);
 const grades=C.approachGradeSummary(approach.segments.flatMap(s=>s.sections));
 assert.equal(grades.highestKnownGrade,'T2');assert.equal(grades.complete,true);
 assert.deepEqual(grades.distribution.map(value=>value.grade),['T1','T2']);
 const right=await network.get(split.upserts[1]!.metadata.segmentId),bad=structuredClone(right);bad.coordinates[bad.coordinates.length-1]=[-9.0005,38.001];bad.metadata.revision++;
 await assert.rejects(network.edit(actor,{...common(),replacements:[],upserts:[{expectedRevision:1,metadata:bad.metadata,coordinates:bad.coordinates,topology:bad.topology}]}),/owning sector or on its boundary/);
 assert.equal((await network.get(right.metadata.segmentId)).metadata.revision,1);assert.equal((await trails.get(trailId)).revision,2);
 const bundles=new OsmPathBundleService(pool,client,true);
 let bundle=await bundles.propose(actor,{mutationId:randomUUID(),sections:split.upserts.map(s=>({segmentId:s.metadata.segmentId,revision:1}))});
 bundle=await bundles.prepare(actor,bundle.id,{expectedRevision:bundle.revision,comment:'Synthetic connected path fixture survey',publicRelease:true});
 bundle=await bundles.approve(actor,bundle.id,bundle.revision,bundle.review!.approvalSha256);
 const lease=()=>({accountMode:'SHARED' as const,accessToken:'synthetic-fixture-only',origin:client.origin,osmUserId:'42',actorUserId:actor,approvalSha256:bundle.review!.approvalSha256,expiresAt:new Date(Date.now()+60000).toISOString()});
 bundle=await bundles.publish(actor,bundle.id,bundle.revision,bundle.review!.approvalSha256,lease());assert.equal(bundle.state,'UNCERTAIN');assert.equal(uploads,1);
 await assert.rejects(bundles.publish(actor,bundle.id,bundle.revision,bundle.review!.approvalSha256,lease()),/Approve/);
 const reconciler=randomUUID(),reconcileLease={...lease(),actorUserId:reconciler};
 await assert.rejects(bundles.reconcile(reconciler,bundle.id,bundle.revision,bundle.review!.approvalSha256,{...reconcileLease,osmUserId:'43'}),/original publishing account/);
 bundle=await bundles.reconcile(reconciler,bundle.id,bundle.revision,bundle.review!.approvalSha256,reconcileLease);assert.equal(bundle.state,'PUBLISHED');assert.equal(uploads,1);loseAck=false;
 assert.equal(bundle.publishedBy,actor);assert.deepEqual(bundle.publishingAccount,{mode:'SHARED',osmUserId:'42'});
 const bindings=(await pool.query('SELECT segment_id,node_ids,way_id FROM rockdev.path_osm_bindings WHERE segment_id=ANY($1::uuid[])',[split.upserts.map(s=>s.metadata.segmentId)])).rows;
 assert.equal(bindings.length,2);assert.equal(new Set(bindings.flatMap(b=>b.node_ids)).size,4);
 // Promotion only follows a verified, active, successfully published dataset.
 // Keep these synthetic activation records inside a rolled-back transaction.
 const promotionDb=await pool.connect();
 try{
  await promotionDb.query('BEGIN');
  const ids=split.upserts.map(s=>s.metadata.segmentId),releaseId='path-promotion-fixture-'+randomUUID(),checkId=randomUUID(),versionId=randomUUID(),key='path-fixture-'+randomUUID();
  await promotionDb.query(`INSERT INTO rockdev.path_osm_bindings SELECT segment_id,'https://www.openstreetmap.org',published_revision,way_id,way_version,node_ids,changeset_id,publication FROM rockdev.path_osm_bindings WHERE segment_id=ANY($1::uuid[])`,[ids]);
  const manifest={releaseId,contract:'topomare.rockdev.approach-network.v1'};
  await promotionDb.query(`INSERT INTO rockdev.approach_network_releases(release_id,manifest,manifest_sha256) VALUES($1,$2::jsonb,rockdev.canonical_json_sha256($2::jsonb))`,[releaseId,JSON.stringify(manifest)]);
  await promotionDb.query(`INSERT INTO rockdev.path_osm_snapshot_matches SELECT $2,segment_id,origin,published_revision,way_id,way_version,'VERIFIED','{}'::jsonb FROM rockdev.path_osm_bindings WHERE segment_id=ANY($1::uuid[]) AND origin='https://www.openstreetmap.org'`,[ids,releaseId]);
  assert.equal((await pathPromotionStates(promotionDb,ids)).get(ids[0]!)!.backing,'AWAITING_REFRESH');
  await promotionDb.query('UPDATE rockdev.shared_approach_runtime_state SET network_release_id=$1 WHERE singleton',[releaseId]);
  assert.equal((await pathPromotionStates(promotionDb,ids)).get(ids[0]!)!.backing,'AWAITING_REFRESH');
  await promotionDb.query('INSERT INTO rockdev.dataset_refresh_schedules(key,title,interval_days) VALUES($1,$1,7)',[key]);
  await promotionDb.query(`INSERT INTO rockdev.dataset_refresh_checks(id,key,outcome,evidence) VALUES($1,$2,'CHANGED','{}')`,[checkId,key]);
  await promotionDb.query(`INSERT INTO rockdev.dataset_refresh_versions(id,key,check_id,fingerprint,evidence) VALUES($1,$2,$3,$4,'{}')`,[versionId,key,checkId,'a'.repeat(64)]);
  await promotionDb.query(`INSERT INTO rockdev.dataset_refresh_publications(id,version_id,action,receipt) VALUES($1,$2,'PUBLISH',$3::jsonb)`,[randomUUID(),versionId,JSON.stringify({activation:{geographic:{approachReleaseId:releaseId}}})]);
  assert.equal((await pathPromotionStates(promotionDb,ids)).get(ids[0]!)!.backing,'OSM');
  assert(trailFullyPromoted(await decorateTrailPromotion(promotionDb,updated)));
  // A section confirmed in OSM is OSM's: RockDev edits must become OSM edits.
  await assert.rejects(assertNotOsmOwned(promotionDb,[ids[0]!]),(e:unknown)=>e instanceof C.RockdevTrailError&&e.code==='osm_owned_section');
  const newer=structuredClone(await network.get(ids[0]!));newer.metadata.revision++;
  await promotionDb.query(`INSERT INTO rockdev.path_segment_revisions(segment_id,revision,payload,payload_sha256,actor_user_id,mutation_id) VALUES($1,2,$2::jsonb,$3,$4,$5)`,[ids[0],C.canonicalJson(newer),'b'.repeat(64),actor,randomUUID()]);
  await promotionDb.query('UPDATE rockdev.path_network_sections SET revision=revision+1 WHERE segment_id=$1',[ids[0]]);
  assert.equal((await pathPromotionStates(promotionDb,ids)).get(ids[0]!)!.backing,'ROCKDEV');
  assert(!trailFullyPromoted(await decorateTrailPromotion(promotionDb,updated)));
  await promotionDb.query('UPDATE rockdev.shared_approach_runtime_state SET network_release_id=NULL WHERE singleton');
  assert.equal((await pathPromotionStates(promotionDb,ids)).get(ids[1]!)!.backing,'AWAITING_REFRESH');
 }finally{await promotionDb.query('ROLLBACK');promotionDb.release();}
 // Joining between vertices updates every approach without changing its ends.
 const left=await network.get(split.upserts[0]!.metadata.segmentId),joined=C.insertPathJunction(left,[-8.99985,38.00015],randomUUID());
 assert(joined.changed);assert.equal(joined.vertex,1);
 await network.edit(actor,{...common(),replacements:[],upserts:[{expectedRevision:left.metadata.revision,metadata:joined.section.metadata,coordinates:joined.section.coordinates,topology:joined.section.topology}]});
 const afterJoin=(await approaches.forPlace(actor,sector)).approaches.find(a=>a.approachId===approachId)!;
 assert.deepEqual(afterJoin.paths[0]!.coordinates[0],coordinates[0]);assert.deepEqual(afterJoin.paths[0]!.coordinates.at(-1),coordinates.at(-1));
 assert.equal(afterJoin.paths[0]!.coordinates.length,coordinates.length+1);assert.equal(afterJoin.paths[0]!.notes,'Keep approach notes');
 assert.equal(afterJoin.segments[0]!.sections[0]!.mode,'FREE');
 const pending={...bundle,id:randomUUID(),revision:1,state:'UNCERTAIN' as const};
 await pool.query('INSERT INTO rockdev.osm_change_bundles(id,origin,revision,payload) VALUES($1,$2,1,$3::jsonb)',[pending.id,pending.origin,C.canonicalJson(pending)]);
 const leftNow=await network.get(left.metadata.segmentId),children=C.splitPathSection(leftNow,1,randomUUID());await network.edit(actor,children);
 await assert.rejects(bundles.propose(actor,{mutationId:randomUUID(),sections:children.upserts.map(s=>({segmentId:s.metadata.segmentId,revision:1}))}),/uncertain contribution/);
 // Retiring a trail must not orphan a live approach or leave a retired-only
 // physical section offered for new joins. Immutable geometry remains readable.
 const probeId=randomUUID(),probeApproach=randomUUID(),probePath=randomUUID(),probeComponent=randomUUID();
 const probeSection:C.ApproachSection={mode:'FREE',coordinates,path:{...metadata,segmentId:probeId},topology:C.defaultPathTopology(probeId,coordinates)};
 await trails.create(actor,{...common(),trailId:probeId,name:'Shared retirement fixture',notes:'',difficulty:null,geometry:{type:'LineString',coordinates},sections:[probeSection]});
 await approaches.create(actor,{...common(),approachId:probeApproach,name:'Retirement sharing fixture',parkingId:null,
  segments:[{segmentId:probeComponent,sections:[probeSection]}],paths:[{pathId:probePath,segmentIds:[probeComponent],notes:'',characteristics:[]}],owners:[{sectorId:sector,pathId:probePath}]});
 await trails.retire(actor,probeId,{...common(),expectedRevision:1});
 assert((await network.list()).sections.some(section=>section.metadata.segmentId===probeId));
 const probeAccess=await approaches.forPlace(actor,sector);
 await approaches.retire(actor,probeApproach,{...common(),expectedIdentityRevision:1,expectedMembershipRevision:1,
  reason:'Synthetic fixture complete',ownerContext:probeAccess.ownerContext.filter(owner=>owner.approachId===probeApproach)});
 assert(!(await network.list()).sections.some(section=>section.metadata.segmentId===probeId));
 assert.equal((await network.get(probeId)).metadata.segmentId,probeId);
 assert.equal((await pool.query('SELECT count(*) FROM rockdev.authored_trail_revisions WHERE trail_id=$1',[probeId])).rows[0].count,'2');
 // Editing an existing OSM object: live baseline, exact diff, publish, and one list with every contribution kind.
 let parkingVersion=4,editUploads=0;
 const editFetch:typeof fetch=async(input,init)=>{const path=new URL(String(input)).pathname;
  if(path==='/api/0.6/node/77.json')return new Response(JSON.stringify({elements:[{type:'node',id:77,version:parkingVersion,lat:38.4,lon:-9.1,tags:{amenity:'parking'}}]}));
  if(path==='/api/0.6/node/77/relations.json'||path==='/api/0.6/node/77/ways.json')return new Response('{"elements":[]}');
  if(path.endsWith('/changeset/create'))return new Response('905');
  if(path.endsWith('/upload')){editUploads++;assert.match(String(init?.body),/<modify><node id="77" version="4" changeset="905" lat="38.4" lon="-9.1"><tag k="access" v="customers"\/><tag k="amenity" v="parking"\/><\/node><\/modify>/);
   return new Response('<diffResult><node old_id="77" new_id="77" new_version="5"/></diffResult>');}
  if(path.endsWith('/close'))return new Response('');throw Error('Unexpected edit fixture path '+path);};
 const edits=new OsmObjectEditService(pool,new OsmClient('https://master.apis.dev.openstreetmap.org',editFetch),true);
 await pool.query(`INSERT INTO rockdev.osm_sources(source_id,edition,revision,permission,permission_reference,actor_user_id) VALUES('own-survey','original',1,'ALLOWED','Own field survey for the edit fixture',$1) ON CONFLICT DO NOTHING`,[actor]);
 const editRequest={mutationId:randomUUID(),kind:'MODIFY' as const,element:{type:'node' as const,id:77,baselineVersion:4},tagChanges:{access:'customers'},notes:'',subject:{kind:'PARKING' as const,id:parking},
  sources:[{sourceId:'own-survey',edition:'original',kind:'SURVEY' as const,permission:'ALLOWED' as const,recordedAt:at}]};
 let edit=await edits.propose(actor,editRequest);assert.equal(edit.title,'Edit amenity=parking · node 77');assert.deepEqual(await edits.propose(actor,editRequest),edit);
 edit=await edits.prepare(actor,edit.id,{expectedRevision:1,comment:'Surveyed parking access on site',publicRelease:true});
 parkingVersion=5;await assert.rejects(edits.approve(actor,edit.id,edit.revision,edit.review!.approvalSha256),/changed on OpenStreetMap|Prepare a new review/);parkingVersion=4;
 edit=await edits.approve(actor,edit.id,edit.revision,edit.review!.approvalSha256);
 const editLease={accountMode:'SHARED' as const,accessToken:'synthetic-fixture-only',origin:'https://master.apis.dev.openstreetmap.org' as const,osmUserId:'42',actorUserId:actor,approvalSha256:edit.review!.approvalSha256,expiresAt:new Date(Date.now()+60000).toISOString()};
 edit=await edits.publish(actor,edit.id,edit.revision,edit.review!.approvalSha256,editLease);
 assert.equal(edit.state,'PUBLISHED');assert.deepEqual(edit.publishedObject,{type:'node',id:77,version:5});assert.equal(editUploads,1);
 const listed=await listOsmContributions(pool,'https://master.apis.dev.openstreetmap.org',actor,{view:'mine'});
 assert.deepEqual(new Set(listed.items.map(i=>i.kind)),new Set(['PATH_BUNDLE','EDIT']));
 assert.equal(listed.items.find(i=>i.kind==='EDIT')!.subject!.id,parking);
 assert.equal((await listOsmContributions(pool,'https://master.apis.dev.openstreetmap.org',actor,{view:'published',subjectId:parking})).items.length,1);
 assert.equal((await listOsmContributions(pool,'https://master.apis.dev.openstreetmap.org',randomUUID(),{view:'mine'})).items.length,0);
 // A new-trail section shared by an approach and its automatic trail: re-drawing it in the approach moves the trail with it.
 const redrawId=randomUUID(),redrawApproach=randomUUID(),redrawPath=randomUUID(),redrawSegment=randomUUID();
 const redrawMetadata:C.PathSectionMetadata={...metadata,segmentId:redrawId};
 const redrawn=(coordinates:C.ApproachCoordinate[],revision:number,seed:string):C.ApproachSection=>({mode:'FREE',coordinates,path:{...redrawMetadata,revision},topology:C.defaultPathTopology(seed,coordinates)});
 await approaches.create(actor,{...common(),approachId:redrawApproach,name:null,parkingId:null,segments:[{segmentId:redrawSegment,sections:[redrawn([[-9.002,38.002],[-8.998,38.003]],1,redrawId)]}],
  paths:[{pathId:redrawPath,segmentIds:[redrawSegment],notes:'',characteristics:[]}],owners:[{sectorId:sector,pathId:redrawPath}]});
 assert.equal((await trails.get(redrawId)).revision,1);
 const redrawAccess=await approaches.forPlace(actor,sector),redrawCurrent=redrawAccess.approaches.find(a=>a.approachId===redrawApproach)!;
 const moved:C.ApproachCoordinate[]=[[-9.002,38.002],[-9.0005,38.004],[-8.998,38.0035]];
 await approaches.segment(actor,redrawApproach,redrawSegment,{...common(),expectedSegmentRevision:redrawCurrent.segments[0]!.revision,
  selectedOwners:[{sectorId:sector,pathId:redrawPath}],sections:[redrawn(moved,2,randomUUID())],ownerContext:redrawAccess.ownerContext.filter(c=>c.approachId===redrawApproach)});
 const followed=await trails.get(redrawId);assert.equal(followed.revision,2);assert.deepEqual(followed.sections![0]!.coordinates,moved);
 console.log(JSON.stringify({passed:true,checks:['osm-owned sections reject RockDev edits','existing OSM object edit: stale baseline refused, exact diff published, unified list','automatic sector and locality names, concurrent counters, name clearing, exact retries and API role permissions','sector endpoint required','parking optional then attachable','split propagates to trail and approach atomically','section grades retained','notes and identity preserved','invalid endpoint edit rolls back every owner','bundle lost acknowledgement reconciles two ways and one shared junction without replay','promotion requires active successful refresh and preserves newer local changes','arbitrary interior junction propagates to saved approach while retaining endpoints']}));
}finally{await pool.end();}

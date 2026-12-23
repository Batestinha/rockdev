import {test,after} from 'node:test';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import {RockdevBrowseV2Service} from '../src/rockdev/browse-v2-service.js';
import pg from 'pg';
import {CatalogSourceImporter} from '../src/rockdev/catalog-source-importer.js';
import {sourcePlaceTree} from '@topomare/rockexplorer/source-place-tree';
import {reconcilePlaceGroups} from '../src/rockdev/place-grouping.js';
import {catalogRecordId} from '../src/rockdev/catalog-import-model.js';
import {RockdevPhotoService} from '../src/rockdev/photo-service.js';
import {discoveryDigest} from '../src/rockdev/discovery-support.js';
import {CollaborationService} from '../src/rockdev/collaboration-service.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {applyUseFeedback} from '../src/rockdev/discovery-use-feedback.js';
import {pointFeedbackPartition} from '../src/rockdev/discovery-point-learning.js';
import {DiscoveryStoredObservationSchema,SourceSpatialObservationV1Schema,ReviewedFactRevisionV1Schema} from '@topomare/rockdev-contracts';
const url=process.env.CATALOG_IMPORT_TEST_DATABASE_URL??process.env.ROCKDEV_TEST_DATABASE_URL;
if(!url||new URL(url).hostname!=='127.0.0.1'||!new URL(url).port||new URL(url).port==='5432'||
  process.env.ROCKDEV_INTEGRATION_ISOLATED!=='1'&&process.env.CATALOG_IMPORT_TEST_DISPOSABLE!=='1')
 throw Error('Use an explicitly disposable local PostGIS fixture on a non-production port');
const owner=new pg.Pool({connectionString:url,max:1});
await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'isolated-catalog-import-test',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),randomUUID()]);
const pool=new pg.Pool({connectionString:url,max:3,options:'-c role=rockdev_api'});
const source=randomUUID(),actor=randomUUID(),hash='a'.repeat(64);
let sequence=Number((await pool.query('SELECT after_sequence FROM rockdev.catalog_import_state')).rows[0].after_sequence),page:any;
const originalFetch=globalThis.fetch;
// RockDB's side of the tree: what it would build from the facts delivered so far.
const treeOfDelivered=async()=>{
  const rows=(await owner.query('SELECT source_id,source_subject_id,sequence,fact FROM rockdev.catalog_import_heads WHERE active ORDER BY sequence')).rows,subjects=new Map<string,any>();
  for(const row of rows){const key=row.source_id+'|'+row.source_subject_id;
    if(!subjects.has(key))subjects.set(key,{sourceId:row.source_id,subjectId:row.source_subject_id,facts:[]});
    subjects.get(key).facts.push({sequence:Number(row.sequence),subjectKind:row.fact.subjectKind,field:row.fact.field,value:row.fact.value});}
  const places=sourcePlaceTree([...subjects.values()]);
  return {schemaVersion:1,contract:'catalog.source-places.v1',digest:discoveryDigest(places),places};
};
const servesFixture=async(url:any)=>new Response(JSON.stringify(String(url).includes('/source-places')?await treeOfDelivered():page),{status:200,headers:{'content-type':'application/json'}});
globalThis.fetch=servesFixture;
const importer=new CatalogSourceImporter(pool,'https://rockdb.example.test/api','fixture-token');
function fact(subject:string,kind:string,field:string,value:unknown,previous?:any){return ReviewedFactRevisionV1Schema.parse({sourceSubjectId:subject,subjectKind:kind,field,value,
 observationId:`${subject}:${field}`,revisionId:randomUUID(),revision:previous?previous.revision+1:1,previousRevisionId:previous?.revisionId??null,sourceVersionId:randomUUID(),
 operation:'upsert',retractionReason:null,visibility:'MEMBERS',uncertain:false,verificationNote:null,
 derivation:{origin:'SOURCE',recipe:'reviewed-source-v1',scannerDerived:false,inputs:[]},factSha256:hash,
 citation:{sourceDocumentId:randomUUID(),pageId:randomUUID(),pageNumber:1,sourceText:'Reviewed source fixture',imageUrl:null,locator:{},evidenceSha256:hash},
 approval:{id:randomUUID(),actorUserId:actor,documentId:randomUUID(),factSha256:hash,evidenceSha256:hash,kind:'fact_decision'}});}
async function deliver(facts:any[],from=source){
 page={schemaVersion:1,contract:'catalog.spatial-facts.v1',through:sequence+facts.length,nextAfter:sequence+facts.length,hasMore:false,
 items:facts.map(f=>({sequence:++sequence,sourceSystem:'CLIMBING_INGEST',sourceId:from,receivedAt:new Date().toISOString(),observationId:f.observationId,revisionId:f.revisionId,unavailable:false,fact:f}))};
 await importer.receivePage();await importer.materialize();await importer.materialize();await importer.materialize();
}
async function withdraw(observations:any[]){
 page={schemaVersion:1,contract:'catalog.spatial-facts.v1',through:sequence+observations.length,nextAfter:sequence+observations.length,hasMore:false,
 items:observations.map(f=>({sequence:++sequence,sourceSystem:'CLIMBING_INGEST',sourceId:source,receivedAt:new Date().toISOString(),observationId:f.observationId,revisionId:randomUUID(),unavailable:true,fact:null}))};
 await importer.receivePage();await importer.materialize();
}
function spatial(subject:string){return SourceSpatialObservationV1Schema.parse({schemaVersion:1,contract:'source.spatial-observation.v1',subject:{sourceSubjectId:subject,kind:'boulder',parentSourceSubjectId:null},role:'subject_position',
 raw:{basis:'printed_coordinates',coordinateText:'-8.9 38.5',geometryText:null,precisionText:'1m',uncertaintyText:'2m',extentText:null,relativeLocation:null,crs:'EPSG:4326',datum:'WGS84',axisOrder:'longitude_latitude'},
 normalized:{crs:'EPSG:4326',geometry:{type:'Point',coordinates:[-8.9,38.5]}},sourcePrecision:{value:1,unit:'metre',description:null},
 positionalUncertainty:{horizontalMetres:2,confidenceLevel:null,method:'source statement'},extent:null,
 normalization:{recipeVersion:'v1',software:'source',softwareVersion:'1',operation:'identity',grids:[],warnings:[]},
 unknownReasons:{crs:null,datum:null,axisOrder:null,sourcePrecision:null,positionalUncertainty:null,normalization:null,extent:'No measured boundary'}});}
after(async()=>{globalThis.fetch=originalFetch;await pool.end();await owner.end();});
test('source imports retain identity, ordinary edits, offline conflicts and withdrawal without negative labels',async()=>{
 const name=fact('b1','boulder','name','Imported Boulder'),area=fact('a1','area','name','Unlocated area');
 await deliver([name,area]);
 const id=catalogRecordId(source,'b1');
 let b=(await pool.query('SELECT * FROM rockdev.boulders WHERE id=$1',[id])).rows[0];
 assert.equal(b.name,'Imported Boulder');assert.equal(b.location,null);assert.equal(b.created_by,null);
 assert.equal((await pool.query("SELECT count(*)::int n FROM rockdev.discovery_observations WHERE observation->>'placeId'=$1",[id])).rows[0].n,0);
 const collaboration=new CollaborationService(pool);
 const mutation={mutationId:randomUUID(),recordKind:'PLACE',recordId:id,fieldKey:'NAME',expectedFieldRevision:1,value:'Local Boulder'};
 await collaboration.mutateOffline(actor,mutation);
 assert.equal((await collaboration.mutateOffline(actor,mutation)).replayed,true);
 const changed=fact('b1','boulder','name','Corrected source',name),description=fact('b1','boulder','description','New source description');
 await deliver([changed,description]);
 b=(await pool.query('SELECT * FROM rockdev.boulders WHERE id=$1',[id])).rows[0];
 assert.equal(b.name,'Local Boulder');assert.equal(b.notes,'New source description');
 const sourceStatus=await importer.source(id),conflict=sourceStatus!.conflicts[0]!;
 await assert.rejects(()=>importer.resolve(actor,conflict.id,'INCOMING',discoveryDigest('stale value')),/local value changed/);
 await importer.resolve(actor,conflict.id,'LOCAL',conflict.expectedLocalSha256);
 assert.equal((await importer.source(id))!.conflicts.length,0);
 assert.equal((await pool.query('SELECT field FROM rockdev.catalog_import_conflicts WHERE source_id=$1',[source])).rows[0].field,'name');
 const p=fact('p1','problem','name',`Problem without a drawing ${source}`),parent=fact('p1','problem','subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:'later'});
 await deliver([p,parent]);
 const pid=catalogRecordId(source,'p1');
 assert.equal((await pool.query('SELECT boulder_id FROM rockdev.undrawn_problems WHERE id=$1',[pid])).rows[0].boulder_id,null);
 await collaboration.mutateOffline(actor,{mutationId:randomUUID(),recordKind:'PROBLEM',recordId:pid,fieldKey:'GRADE_VALUE',expectedFieldRevision:1,value:'6A'});
 await deliver([fact('later','boulder','name','Parent arrives later')]);
 assert.equal((await pool.query('SELECT boulder_id FROM rockdev.undrawn_problems WHERE id=$1',[pid])).rows[0].boulder_id,catalogRecordId(source,'later'));
 assert.equal((await owner.query('SELECT place_id FROM rockdev.service_projection_dirty_v6 WHERE record_id=$1',[pid])).rows[0].place_id,catalogRecordId(source,'later'));
 assert.equal((await collaboration.read({recordKind:'PROBLEM',recordId:pid,fieldKey:'GRADE_VALUE'})).value,'6A');
 const browse=await new RockdevBrowseV2Service(pool).page({mode:'FLAT',q:`Problem without a drawing ${source}`,kind:'PROBLEM'});
 assert.equal(browse.nodes[0]?.problemId,pid);assert.equal(browse.nodes[0]?.photoId,null);
 const photos=new RockdevPhotoService(pool,{check:async()=>({allowed:true})} as never,{
  authorizeUpload:async()=>({uploadUrl:'https://fixture.invalid/upload',uploadMethod:'PUT',requiredHeaders:{}}),
  finalizeUpload:async()=>({objectKey:`sha256/aa/${hash}`,sha256:hash,byteSize:2048,mimeType:'image/jpeg',width:100,height:100,canonicalPixelSha256:'b'.repeat(64),pixelDecoderSha256:'c'.repeat(64),verifiedAt:new Date().toISOString()}),
  authorizeRead:async()=>({url:'https://fixture.invalid/photo',expiresAt:new Date(Date.now()+60000).toISOString()}),
 });
 const upload=await photos.createUploadIntent(actor,catalogRecordId(source,'later'),{mutationId:randomUUID(),fileName:'fixture.jpg',byteSize:2048,mimeType:'image/jpeg',sha256:hash,width:100,height:100,capturedAt:new Date().toISOString()});
 const photo=await photos.completeUpload(actor,upload.uploadId,{}),drawing=await photos.startTopo(actor,photo.photoId,{expectedBackgroundPixelSha256:'b'.repeat(64)});
 const metadata=(await pool.query('SELECT * FROM rockdev.undrawn_problems WHERE id=$1',[pid])).rows[0];
 const drawRequest={mutationId:randomUUID(),problemName:metadata.name,description:metadata.description,gradeSystem:'Font',gradeValue:'6A',observedAt:new Date().toISOString(),characteristics:[]};
 const attach={draft:true,sourceProblemId:pid,expectedSourceRevision:Number(metadata.revision)};
 assert.equal((await photos.createLine(actor,drawing.drawingDocumentId,drawRequest,attach)).lineId,pid);
 assert.equal((await photos.createLine(actor,drawing.drawingDocumentId,drawRequest,attach)).replayed,true);
 assert.equal((await pool.query('SELECT count(*)::int n FROM rockdev.topo_lines WHERE id=$1',[pid])).rows[0].n,1);
 await deliver([fact('p1','problem','name','Source corrected problem',p)]);
 assert.equal((await pool.query('SELECT problem_name,grade_value FROM rockdev.topo_lines WHERE id=$1',[pid])).rows[0].problem_name,'Source corrected problem');
 assert.equal((await pool.query('SELECT grade_value FROM rockdev.topo_lines WHERE id=$1',[pid])).rows[0].grade_value,'6A');
 const point=fact('located','boulder','spatial_observation',spatial('located'));
 await deliver([point]);
 const located=catalogRecordId(source,'located'),observation=(await pool.query("SELECT observation FROM rockdev.discovery_observations WHERE method='CATALOG_SOURCE' AND observation->>'placeId'=$1",[located])).rows[0]?.observation;
 assert.ok(observation);assert.equal(observation.presence,'PRESENT');DiscoveryStoredObservationSchema.parse(observation);
 await withdraw([point]);
 assert.equal((await pool.query('SELECT archived_at FROM rockdev.boulders WHERE id=$1',[located])).rows[0].archived_at!==null,true);
 assert.equal((await pool.query("SELECT count(*)::int n FROM rockdev.discovery_effective_observations WHERE observation->>'placeId'=$1",[located])).rows[0].n,0);
 assert.equal((await pool.query("SELECT count(*)::int n FROM rockdev.discovery_observations WHERE presence='ABSENT'")).rows[0].n,0);
 await withdraw([changed,description]);
 assert.equal((await pool.query('SELECT archived_at FROM rockdev.boulders WHERE id=$1',[id])).rows[0].archived_at,null);
 assert.equal((await pool.query('SELECT after_sequence::int n FROM rockdev.catalog_import_state')).rows[0].n,sequence);
});
test('imported sectors keep their borders, take in new nearby boulders and follow the source',async()=>{
 const relation=(subject:string,kind:string,target:string,previous?:any)=>fact(subject,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:target},previous);
 const placed=(subject:string,lon:number)=>{const value=spatial(subject);value.normalized!.geometry={type:'Point',coordinates:[lon,38.5]};return fact(subject,'boulder','spatial_observation',value);};
 const sectorId=(name:string)=>catalogRecordId(source,name);
 const parentOf=async(id:string)=>(await pool.query('SELECT parent_place_id FROM rockdev.boulders WHERE id=$1',[id])).rows[0].parent_place_id;
 const names=[fact('border-area','area','name','Border area'),fact('border-s1','sector','name','First sector'),fact('border-s2','sector','name','Second sector')];
 const sectorLinks=[relation('border-s1','sector','border-area'),relation('border-s2','sector','border-area')];
 await deliver([...names,...sectorLinks]);
 // Every boulder is within 100 m of the next, which would make one sector anywhere else.
 const moved=relation('border-b2','boulder','border-s1');
 await deliver([fact('border-b1','boulder','name','B1'),placed('border-b1',-8.9),relation('border-b1','boulder','border-s1'),
  fact('border-b2','boulder','name','B2'),placed('border-b2',-8.9002),moved,
  fact('border-b3','boulder','name','B3'),placed('border-b3',-8.9004),relation('border-b3','boulder','border-s2'),
  fact('border-b4','boulder','name','B4'),placed('border-b4',-8.9006),relation('border-b4','boulder','border-s2')]);
 for(const [boulder,sector] of [['b1','s1'],['b2','s1'],['b3','s2'],['b4','s2']])
  assert.equal(await parentOf(catalogRecordId(source,`border-${boulder}`)),sectorId(`border-${sector}`),`${boulder} stays in ${sector}`);
 const sectors=async()=>(await pool.query(`SELECT a.name a,b.name b,ST_Intersects(a.footprint,b.footprint) overlap FROM rockdev.development_place_containers a,rockdev.development_place_containers b WHERE a.id=$1 AND b.id=$2`,[sectorId('border-s1'),sectorId('border-s2')])).rows[0];
 assert.deepEqual(await sectors(),{a:'First sector',b:'Second sector',overlap:false});
 // A boulder someone adds nearby joins the closest imported sector; one far away gets its own.
 const insert=async(lon:number)=>{const id=randomUUID();await owner.query(`INSERT INTO rockdev.boulders(id,site_id,name,source_kind,created_by,place_epoch,location,position_source,creation_origin,standalone_lifecycle,feature_kind)
  VALUES($1,NULL,'Added','DIRECT',$2,2,ST_SetSRID(ST_Point($3,38.5),4326),'MANUAL','DIRECT','POTENTIAL_UNVISITED','BOULDER')`,[id,actor,lon]);return id;};
 const near=await insert(-8.9007),far=await insert(-8.8);
 const regroup=async()=>{const c=await pool.connect();try{await c.query('BEGIN');await c.query("SELECT set_config('rockdev.actor_service','rockdev.catalog-import',true)");await reconcilePlaceGroups(c,null,randomUUID());await c.query('COMMIT');}catch(e){await c.query('ROLLBACK');throw e;}finally{c.release();}};
 await regroup();
 assert.equal(await parentOf(near),sectorId('border-s2'));
 assert.notEqual(await parentOf(far),sectorId('border-s2'));assert.notEqual(await parentOf(far),sectorId('border-s1'));
 assert.equal((await sectors()).b,'Second sector');
 await regroup();
 assert.equal(await parentOf(near),sectorId('border-s2'),'stable on the next pass');
 // The source moves a boulder between its sectors, and a sector it withdraws retires once empty.
 await deliver([relation('border-b2','boulder','border-s2',moved)]);
 assert.equal(await parentOf(catalogRecordId(source,'border-b2')),sectorId('border-s2'));
 await deliver([relation('border-b1','boulder','border-s2',fact('border-b1','boulder','subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:'border-s1'}))]);
 await withdraw([names[1],sectorLinks[0]]);
 const retired=(await pool.query('SELECT tombstoned_at FROM rockdev.development_place_containers WHERE id=$1',[sectorId('border-s1')])).rows[0];
 assert.ok(retired.tombstoned_at,'an empty withdrawn sector retires');
});
test('a source moving a sector outside its automatic shape takes the shape along, and one bad subject holds nothing back',async()=>{
 const at=(subject:string,lon:number,previous?:any)=>{const value=spatial(subject);value.subject.kind='sector';value.normalized!.geometry={type:'Point',coordinates:[lon,38.6]};return fact(subject,'sector','spatial_observation',value,previous);};
 const first=at('moved-sector',-8.5);
 await deliver([fact('moved-sector','sector','name','Moved sector'),first]);
 const id=catalogRecordId(source,'moved-sector');
 await deliver([at('moved-sector',-8.45,first)]);
 const place=(await pool.query(`SELECT ST_X(label_point) x,ST_Covers(footprint,label_point) inside,footprint_mode FROM rockdev.development_place_containers WHERE id=$1`,[id])).rows[0];
 assert.ok(Math.abs(place.x+8.45)<1e-6,'the point follows the source');
 assert.equal(place.inside,true);
 await owner.query(`ALTER TABLE rockdev.development_place_containers ADD CONSTRAINT import_test_refusal CHECK (name<>'Refused sector') NOT VALID`);
 try{
  await deliver([fact('refused-sector','sector','name','Refused sector'),at('refused-sector',-8.4),fact('accepted-sector','sector','name','Accepted sector'),at('accepted-sector',-8.3)]);
  assert.equal((await pool.query('SELECT 1 FROM rockdev.development_place_containers WHERE id=$1',[catalogRecordId(source,'accepted-sector')])).rowCount,1,'the next subject still arrives');
  assert.equal((await pool.query(`SELECT 1 FROM rockdev.catalog_import_conflicts WHERE source_subject_id='refused-sector' AND field='importFailure'`)).rowCount,1,'the failure is recorded');
  assert.equal((await pool.query(`SELECT 1 FROM rockdev.catalog_import_queue WHERE source_subject_id='refused-sector'`)).rowCount,0);
 }finally{await owner.query('ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT import_test_refusal');}
});
test('a region a source states holds its areas against distance, and sources naming it share it',async()=>{
 const other=randomUUID(),third=randomUUID(),point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;
  return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const place=(subject:string,kind:string,name:string,x:number,y:number,parent?:string)=>[fact(subject,kind,'name',name),fact(subject,kind,'spatial_observation',point(subject,x,y,kind)),
  ...(parent?[fact(subject,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:parent})]:[])];
 await deliver([...place('range','region','Serra Fixture',-9.0,38.60),...place('north','area','North Fixture',-9.0,38.60,'range'),...place('far','area','Far Fixture',-9.0,38.70,'range')],other);
 await deliver([...place('range-too','region','serra fixture',-9.0,38.65),...place('middle','area','Middle Fixture',-9.0,38.65,'range-too')],third);
 await deliver([...place('coast','region','Coast Fixture',-9.0,38.61),...place('beach','area','Beach Fixture',-9.0,38.61,'coast')],randomUUID());
 const parents=async()=>Object.fromEntries((await pool.query(`SELECT area.name,region.name region FROM rockdev.development_place_containers area
   JOIN rockdev.development_place_containers region ON region.id=area.parent_id WHERE area.kind='AREA' AND area.tombstoned_at IS NULL AND area.name LIKE '% Fixture'`)).rows.map(row=>[row.name,row.region]));
 const expected={'North Fixture':'Serra Fixture','Far Fixture':'Serra Fixture','Middle Fixture':'Serra Fixture','Beach Fixture':'Coast Fixture'};
 assert.deepEqual(await parents(),expected,'the coast stays out though it is beside the range');
 await pool.connect().then(async c=>{try{await c.query('BEGIN');await reconcilePlaceGroups(c,null,randomUUID());await c.query('COMMIT');}finally{c.release();}});
 assert.deepEqual(await parents(),expected,'regrouping by distance leaves it alone');
});

test('a sector stays in the area its source states, however close another area is',async()=>{
 const point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;
  return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const place=(subject:string,kind:string,name:string,x:number,y:number,parent?:string)=>[fact(subject,kind,'name',name),fact(subject,kind,'spatial_observation',point(subject,x,y,kind)),
  ...(parent?[fact(subject,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:parent})]:[])];
 await deliver([...place('area-a','area','Area A Fixture',-9.5,38.5),...place('sector-a','sector','Sector A Fixture',-9.5,38.5,'area-a'),
  ...place('inner-a','sector','Inner A Fixture',-9.5001,38.5,'sector-a')],randomUUID());
 await deliver([...place('area-b','area','Area B Fixture',-9.501,38.5),...place('sector-b','sector','Sector B Fixture',-9.501,38.5,'area-b')],randomUUID());
 const parents=async()=>Object.fromEntries((await pool.query(`SELECT sector.name,area.name area FROM rockdev.development_place_containers sector
   JOIN rockdev.development_place_containers area ON area.id=sector.parent_id WHERE sector.kind='SECTOR' AND sector.tombstoned_at IS NULL AND sector.name IN('Sector A Fixture','Inner A Fixture','Sector B Fixture')`)).rows.map(row=>[row.name,row.area]));
 await pool.connect().then(async c=>{try{await c.query('BEGIN');await reconcilePlaceGroups(c,null,randomUUID());await c.query('COMMIT');}finally{c.release();}});
 assert.deepEqual(await parents(),{'Sector A Fixture':'Area A Fixture','Inner A Fixture':'Area A Fixture','Sector B Fixture':'Area B Fixture'});
});

test('two sources that stated one area end up sharing it',async()=>{
 const point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;
  return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const place=(subject:string,kind:string,name:string,x:number,y:number,parent?:string)=>[fact(subject,kind,'name',name),fact(subject,kind,'spatial_observation',point(subject,x,y,kind)),
  ...(parent?[fact(subject,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:parent})]:[])];
 // The second was too far away to share when it arrived.
 const firstSource=randomUUID(),secondSource=randomUUID(),far=place('shared-2','area','Shared Fixture',-7.5,38.5);
 await deliver([...place('shared-1','area','Shared Fixture',-8.0,38.5),...place('in-1','sector','In One Fixture',-8.0,38.5,'shared-1')],firstSource);
 await deliver([...far,...place('in-2','sector','In Two Fixture',-7.5,38.5,'shared-2')],secondSource);
 const live=async()=>(await pool.query(`SELECT count(*)::int n FROM rockdev.development_place_containers WHERE name='Shared Fixture' AND tombstoned_at IS NULL`)).rows[0].n;
 assert.equal(await live(),2);
 // A sector already retired from it must not stop the two sharing.
 await deliver([...place('gone','sector','Gone Fixture',-7.5,38.5,'shared-2')],secondSource);
 await pool.query(`UPDATE rockdev.development_place_containers SET tombstoned_at=clock_timestamp(),tombstoned_service='rockdev.catalog-import',tombstone_reason='automatic_sector_retired',aggregate_revision=aggregate_revision+1 WHERE name='Gone Fixture'`);
 await deliver([fact('shared-2','area','spatial_observation',point('shared-2',-8.001,38.5,'area'),far[1])],secondSource);
 assert.equal(await live(),1,'one area');
 const parents=(await pool.query(`SELECT sector.name,area.name area FROM rockdev.development_place_containers sector JOIN rockdev.development_place_containers area ON area.id=sector.parent_id WHERE sector.name IN('In One Fixture','In Two Fixture')`)).rows;
 assert.deepEqual(parents.map(row=>row.area),['Shared Fixture','Shared Fixture']);
 assert.equal(new Set((await pool.query(`SELECT parent_id FROM rockdev.development_place_containers WHERE name IN('In One Fixture','In Two Fixture')`)).rows.map(row=>row.parent_id)).size,1);
});

test('a new parent from a source moves the place with no boulder involved, and a person\'s region keeps it',async()=>{
 const point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;
  return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const relation=(subject:string,kind:string,parent:string)=>fact(subject,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:parent});
 const place=(subject:string,kind:string,name:string,x:number,y:number,parent?:string)=>[fact(subject,kind,'name',name),fact(subject,kind,'spatial_observation',point(subject,x,y,kind)),...(parent?[relation(subject,kind,parent)]:[])];
 const from=randomUUID();
 await deliver([...place('first-range','region','First Reading Fixture',-6.0,38.5),...place('moving-area','area','Moving Fixture',-6.0,38.5,'first-range')],from);
 const region=async()=>(await pool.query(`SELECT region.name FROM rockdev.development_place_containers area JOIN rockdev.development_place_containers region ON region.id=area.parent_id WHERE area.name='Moving Fixture' AND area.tombstoned_at IS NULL`)).rows[0]?.name;
 assert.equal(await region(),'First Reading Fixture');
 await deliver([...place('later-range','region','Later Reading Fixture',-6.0,38.5),relation('moving-area','area','later-range')],from);
 await importer.materialize();
 assert.equal(await region(),'Later Reading Fixture');
 await pool.query(`UPDATE rockdev.development_place_containers SET last_human_editor_id=$1,last_human_edit_at=clock_timestamp(),aggregate_revision=aggregate_revision+1 WHERE name='Later Reading Fixture'`,[randomUUID()]);
 await deliver([...place('third-range','region','Third Reading Fixture',-6.0,38.5),relation('moving-area','area','third-range')],from);
 await importer.materialize();
 assert.equal(await region(),'Later Reading Fixture','what a person arranged stays');
});

test('a problem under an area two sources share reaches that area',async()=>{
 const point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;
  return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const place=(subject:string,kind:string,name:string,x:number,y:number)=>[fact(subject,kind,'name',name),fact(subject,kind,'spatial_observation',point(subject,x,y,kind))];
 await deliver(place('shared-one','area','Shared Fixture',-9.6,38.4),randomUUID());
 await deliver([...place('shared-two','area','Shared Fixture',-9.6,38.4),fact('loose-climb','problem','name','Loose Climb Fixture'),
  fact('loose-climb','problem','spatial_observation',point('loose-climb',-9.6,38.4,'problem')),
  fact('loose-climb','problem','subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:'shared-two'})],randomUUID());
 const found=(await pool.query(`SELECT place.name,place.kind FROM rockdev.undrawn_problems problem JOIN rockdev.development_place_containers place ON place.id=problem.container_place_id WHERE problem.name='Loose Climb Fixture'`)).rows;
 assert.deepEqual(found.map(row=>[row.name,row.kind]),[['Shared Fixture','AREA']]);
});

test('a place from a source sits at the centre of its boulders, not where a source point says',async()=>{
 const point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;
  return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const place=(subject:string,kind:string,name:string,x:number,y:number,parent?:string)=>[fact(subject,kind,'name',name),fact(subject,kind,'spatial_observation',point(subject,x,y,kind)),
  ...(parent?[fact(subject,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:parent})]:[])];
 await deliver([...place('centre-area','area','Centre Area Fixture',-9.7,38.3),...place('centre-sector','sector','Centre Sector Fixture',-9.71,38.3,'centre-area'),
  ...place('centre-a','boulder','Centre A Fixture',-9.7,38.3,'centre-sector'),...place('centre-b','boulder','Centre B Fixture',-9.7002,38.3,'centre-sector')],randomUUID());
 await pool.connect().then(async c=>{try{await c.query('BEGIN');await reconcilePlaceGroups(c,null,randomUUID());await c.query('COMMIT');}finally{c.release();}});
 const rows=(await pool.query(`SELECT name,ST_X(label_point) x,ST_Y(label_point) y FROM rockdev.development_place_containers WHERE name IN('Centre Sector Fixture','Centre Area Fixture')`)).rows;
 for(const row of rows){assert.ok(Math.abs(row.x-(-9.7001))<1e-6,`${row.name} x ${row.x}`);assert.ok(Math.abs(row.y-38.3)<1e-5,`${row.name} y ${row.y}`);}
 assert.equal(rows.length,2);
 await pool.query(`UPDATE rockdev.development_place_containers SET name_components=ARRAY['Centre Area Fixture','Merged Away'],aggregate_revision=aggregate_revision+1 WHERE name='Centre Area Fixture'`);
 await pool.connect().then(async c=>{try{await c.query('BEGIN');await reconcilePlaceGroups(c,null,randomUUID());await c.query('COMMIT');}finally{c.release();}});
 assert.deepEqual((await pool.query(`SELECT name_components FROM rockdev.development_place_containers WHERE name='Centre Area Fixture'`)).rows[0].name_components,[],'a place from a source keeps only its own name');
});

test('a landmark a source names is listed under its place, and leaves when the source withdraws it',async()=>{
 const point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;
  return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const place=(subject:string,kind:string,name:string,x:number,y:number,parent?:string)=>[fact(subject,kind,'name',name),fact(subject,kind,'spatial_observation',point(subject,x,y,kind)),
  ...(parent?[fact(subject,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:parent})]:[])];
 const source=randomUUID();
 await deliver([...place('landmark-area','area','Landmark Area Fixture',-9.8,38.2),...place('landmark-sector','sector','Landmark Sector Fixture',-9.8,38.2,'landmark-area'),
  ...place('old-mill','place','Old Mill Fixture',-9.8001,38.2,'landmark-sector')],source);
 const row=(await pool.query(`SELECT landmark.name,parent.name parent,ST_X(landmark.location) x,landmark.withdrawn_at FROM rockdev.catalog_source_landmarks landmark
  JOIN rockdev.development_place_containers parent ON parent.id=landmark.parent_record_id WHERE landmark.source_id=$1`,[source])).rows[0];
 assert.equal(row.name,'Old Mill Fixture');assert.equal(row.parent,'Landmark Sector Fixture');assert.ok(Math.abs(row.x+9.8001)<1e-9);assert.equal(row.withdrawn_at,null);
 assert.equal((await pool.query(`SELECT count(*)::int n FROM rockdev.boulders WHERE name='Old Mill Fixture'`)).rows[0].n,0,'a landmark is not a climbing place');
 const browse=new RockdevBrowseV2Service(pool as never);
 const listed=await browse.page({mode:'FLAT',q:'Old Mill',records:'PLACES',landmarks:'INCLUDE',limit:10});
 assert.deepEqual(listed.nodes.map((node:any)=>[node.kind,node.name,node.path.at(-2).name]),[['LANDMARK','Old Mill Fixture','Landmark Sector Fixture']]);
 assert.equal((await browse.page({mode:'FLAT',q:'Old Mill',records:'PLACES',limit:10})).nodes.length,0,'a page that does not ask gets none');
});

test('a place from a source is at Development advanced with or without boulders, and a group of its own is not',async()=>{
 const from=randomUUID(),stage=async(id:string)=>(await pool.query('SELECT lifecycle FROM rockdev.development_place_containers WHERE id=$1',[id])).rows[0]?.lifecycle;
 const link=(child:string,kind:string,target:string)=>fact(child,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:target});
 await deliver([fact('stage-area','area','name','Stage area'),fact('stage-sector','sector','name','Empty sector'),link('stage-sector','sector','stage-area')],from);
 const sector=catalogRecordId(from,'stage-sector'),area=catalogRecordId(from,'stage-area');
 assert.equal(await stage(sector),'DEVELOPMENT_ADVANCED','a sector the source names with nothing in it yet');
 assert.equal(await stage(area),'DEVELOPMENT_ADVANCED','the area above it');
 await owner.query("UPDATE rockdev.development_place_containers SET aggregate_revision=aggregate_revision+1 WHERE id=$1",[sector]);
 assert.equal(await stage(sector),'DEVELOPMENT_ADVANCED','any later change keeps it there');
 const own=randomUUID();
 await owner.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,lifecycle,label_point,footprint,footprint_mode,source_kind,created_by,grouping_mode)
   VALUES($1,'SECTOR',NULL,0,'Own empty group','DEVELOPMENT_ADVANCED',ST_SetSRID(ST_Point(-9.2,38.6),4326),ST_Buffer(ST_SetSRID(ST_Point(-9.2,38.6),4326)::geography,25)::geometry,'AUTOMATIC','DIRECT',$2,'AUTOMATIC')`,[own,actor]);
 assert.equal(await stage(own),'POTENTIAL_UNVISITED','a group nobody imported still follows what is inside it');
});

test('one sector per name: an empty one joins the one holding the boulders, with what was under it',async()=>{
 const from=randomUUID(),other=randomUUID();
 const point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const link=(child:string,kind:string,target:string)=>fact(child,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:target});
 await deliver([fact('dup-area','area','name','Dup Area'),fact('dup-empty','sector','name','DUP SECTOR'),link('dup-empty','sector','dup-area'),fact('dup-empty','sector','spatial_observation',point('dup-empty',-9.3,38.7,'sector')),
   fact('dup-line','problem','name','Dup Line'),link('dup-line','problem','dup-empty')],from);
 await deliver([fact('dup-area-2','area','name','Dup Area'),fact('dup-full','sector','name','Dup Sector'),link('dup-full','sector','dup-area-2'),
   fact('dup-b','boulder','name','Dup Boulder'),fact('dup-b','boulder','spatial_observation',point('dup-b',-9.33,38.7,'boulder')),link('dup-b','boulder','dup-full')],other);
 const live=(await pool.query(`SELECT id,name,parent_id,lifecycle FROM rockdev.development_place_containers WHERE kind='SECTOR' AND lower(name)='dup sector' AND tombstoned_at IS NULL`)).rows;
 assert.equal(live.length,1,'one sector');assert.equal(live[0].name,'Dup Sector');assert.equal(live[0].lifecycle,'DEVELOPMENT_ADVANCED');
 assert.equal((await pool.query('SELECT parent_place_id FROM rockdev.boulders WHERE id=$1',[catalogRecordId(other,'dup-b')])).rows[0].parent_place_id,live[0].id);
 assert.equal((await pool.query('SELECT container_place_id FROM rockdev.undrawn_problems WHERE id=$1',[catalogRecordId(from,'dup-line')])).rows[0].container_place_id,live[0].id);
 const shape=await pool.query('SELECT ST_X(label_point) x FROM rockdev.development_place_containers WHERE id=$1',[live[0].id]);
 assert.ok(Math.abs(shape.rows[0].x+9.33)<1e-6,'it sits at its boulders, not where a sketch put the other');
});

test('what a source moves reaches boulders, problems and landmarks through the tree, and a person\'s edit stays',async()=>{
 const from=randomUUID();
 const point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const named=fact('tree-b','boulder','name','Before');const position=fact('tree-b','boulder','spatial_observation',point('tree-b',-9.2,38.7,'boulder'));
 const kept=fact('tree-k','boulder','name','Kept by source');const line=fact('tree-p','problem','name','Line before');
 await deliver([fact('tree-a','area','name','Tree Area'),fact('tree-s','sector','name','Tree Sector'),fact('tree-s','sector','subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:'tree-a'}),
   named,position,fact('tree-b','boulder','subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:'tree-s'}),kept,
   line,fact('tree-p','problem','subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:'tree-b'})],from);
 const boulder=catalogRecordId(from,'tree-b'),keptId=catalogRecordId(from,'tree-k'),problem=catalogRecordId(from,'tree-p');
 await owner.query("SELECT set_config('rockdev.human_actor_id',$1,false)",[actor]);
 await owner.query("UPDATE rockdev.boulders SET name='A person named this',aggregate_revision=aggregate_revision+1 WHERE id=$1",[keptId]);
 await owner.query("SELECT set_config('rockdev.human_actor_id','',false)");
 await deliver([fact('tree-b','boulder','name','After',named),fact('tree-b','boulder','spatial_observation',point('tree-b',-9.21,38.71,'boulder'),position),
   fact('tree-k','boulder','name','Source changed its mind',kept),fact('tree-p','problem','name','Line after',line)],from);
 const row=(await pool.query('SELECT name,ST_X(location) x FROM rockdev.boulders WHERE id=$1',[boulder])).rows[0];
 assert.equal(row.name,'After');assert.ok(Math.abs(row.x+9.21)<1e-9);
 assert.equal((await pool.query('SELECT name FROM rockdev.boulders WHERE id=$1',[keptId])).rows[0].name,'A person named this');
 assert.equal((await pool.query('SELECT name FROM rockdev.undrawn_problems WHERE id=$1',[problem])).rows[0].name,'Line after');
});

test('a stray boulder joins a sector within distance or gets its own chain, and created containers come and go',async()=>{
 const point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const link=(child:string,kind:string,target:string)=>fact(child,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:target});
 const parent=async(boulder:string)=>(await pool.query('SELECT parent_place_id FROM rockdev.boulders WHERE id=$1',[boulder])).rows[0].parent_place_id;
 const place=async(id:string)=>(await pool.query('SELECT id,kind,parent_id,name,lifecycle,tombstoned_at FROM rockdev.development_place_containers WHERE id=$1',[id])).rows[0];
 const home=randomUUID(),stray=randomUUID(),far=randomUUID();
 await deliver([fact('held-a','area','name','Held Area'),fact('held-s','sector','name','Held Sector'),link('held-s','sector','held-a'),
   fact('held-b','boulder','name','Held Boulder'),fact('held-b','boulder','spatial_observation',point('held-b',-8.5,39.5,'boulder')),link('held-b','boulder','held-s')],home);
 await deliver([fact('near-b','boulder','name','Near Stray'),fact('near-b','boulder','spatial_observation',point('near-b',-8.5005,39.5,'boulder'))],stray);
 assert.equal(await parent(catalogRecordId(stray,'near-b')),catalogRecordId(home,'held-s'),'within distance it joins');
 const farPosition=fact('far-b','boulder','spatial_observation',point('far-b',-7.2,41.2,'boulder'));
 await deliver([fact('far-b','boulder','name','Far Stray'),farPosition],far);
 const sector=await place(await parent(catalogRecordId(far,'far-b')));
 assert.equal(sector.kind,'SECTOR');assert.equal(sector.lifecycle,'DEVELOPMENT_ADVANCED');
 const area=await place(sector.parent_id),region=await place(area.parent_id);
 assert.equal(area.kind,'AREA');assert.equal(region.kind,'REGION');assert.equal(region.parent_id,null);
 // It comes within reach of a stated sector: the created chain merges away; the stated sector never moves.
 await deliver([fact('far-b','boulder','spatial_observation',point('far-b',-8.5002,39.5,'boulder'),farPosition)],far);
 assert.equal(await parent(catalogRecordId(far,'far-b')),catalogRecordId(home,'held-s'));
 for(const id of [sector.id,area.id,region.id])assert.ok((await place(id)).tombstoned_at,'created container retired');
 assert.equal((await place(catalogRecordId(home,'held-s'))).tombstoned_at,null);
});

test('a sector the source now says is a landmark leaves the map as a sector, and its boulders move up',async()=>{
 const from=randomUUID();
 const point=(subject:string,x:number,y:number,kind:string)=>{const value=spatial(subject) as any;return {...value,subject:{...value.subject,sourceSubjectId:subject,kind},normalized:{...value.normalized,geometry:{type:'Point',coordinates:[x,y]}}};};
 const link=(child:string,kind:string,target:string,previous?:any)=>fact(child,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:target},previous);
 const name=fact('heap','sector','name','Rocky Heap Fixture'),within=link('heap','sector','heap-real'),rock=link('heap-b','boulder','heap');
 await deliver([fact('heap-a','area','name','Heap Area'),fact('heap-real','sector','name','Heap Real Sector'),link('heap-real','sector','heap-a'),name,within,
   fact('heap-b','boulder','name','Heap Boulder'),fact('heap-b','boulder','spatial_observation',point('heap-b',-8.6,39.1,'boulder')),rock],from);
 const sector=catalogRecordId(from,'heap'),boulder=catalogRecordId(from,'heap-b');
 assert.equal((await pool.query('SELECT parent_place_id FROM rockdev.boulders WHERE id=$1',[boulder])).rows[0].parent_place_id,sector);
 const asPlace=(previous:any)=>{const next=fact(previous.sourceSubjectId,'place',previous.field,previous.value,previous);return next;};
 await deliver([asPlace(name),asPlace(within),link('heap-b','boulder','heap-real',rock)],from);
 assert.equal((await pool.query('SELECT parent_place_id FROM rockdev.boulders WHERE id=$1',[boulder])).rows[0].parent_place_id,catalogRecordId(from,'heap-real'),'its boulder moved up');
 assert.ok((await pool.query('SELECT tombstoned_at FROM rockdev.development_place_containers WHERE id=$1',[sector])).rows[0].tombstoned_at,'the sector is gone');
 const landmark=(await pool.query('SELECT name,parent_record_id,withdrawn_at FROM rockdev.catalog_source_landmarks WHERE source_id=$1 AND source_subject_id=$2',[from,'heap'])).rows[0];
 assert.equal(landmark.name,'Rocky Heap Fixture');assert.equal(landmark.withdrawn_at,null);assert.equal(landmark.parent_record_id,catalogRecordId(from,'heap-real'));
});

test('a subject sharing a place gains no record when it arrives again, and a stray copy retires',async()=>{
 const first=randomUUID(),second=randomUUID(),third=randomUUID(),live=async()=>(await pool.query("SELECT id FROM rockdev.development_place_containers WHERE name='Copy Range' AND tombstoned_at IS NULL")).rows;
 await deliver([fact('copy-r','region','name','Copy Range')],first);
 const again=fact('copy-r','region','name','Copy Range');
 await deliver([again],second);
 assert.equal((await live()).length,1);
 await deliver([fact('copy-r','region','description','The range again.',undefined)],second);
 assert.equal((await live()).length,1,'arriving again makes no second one');
 await deliver([fact('copy-r','region','name','Copy Range')],third);
 const own=randomUUID();
 const service=await pool.connect();
 try{await service.query('BEGIN');await service.query("SELECT set_config('rockdev.actor_service','rockdev.catalog-import',true)");
  await service.query(`INSERT INTO rockdev.development_place_containers(id,kind,parent_id,depth,name,notes,lifecycle,footprint_mode,source_kind,created_by,grouping_mode) VALUES($1,'REGION',NULL,0,'Copy Range','','DEVELOPMENT_ADVANCED','AUTOMATIC','CATALOG',NULL,'AUTOMATIC')`,[own]);
  await service.query('COMMIT');}catch(error){await service.query('ROLLBACK');throw error;}finally{service.release();}
 await owner.query('UPDATE rockdev.catalog_source_bindings SET record_id=$1,withdrawn_at=NULL WHERE source_id=$2 AND source_subject_id=$3',[own,third,'copy-r']);
 assert.equal((await live()).length,2,'the copy an earlier release left');
 await deliver([fact('copy-other','area','name','Copy Trigger')],third);
 assert.equal((await live()).length,1,'the copy retires');
});

test('a restarted importer resumes the same watermark before materializing, and rejects partial final pages',async()=>{
 const first=fact('paged','boulder','name','Before the watermark'),last=fact('paged','boulder','description','Complete after restart');
 const start=sequence,through=start+2;
 const item=(f:any,n:number)=>({sequence:n,sourceSystem:'CLIMBING_INGEST',sourceId:source,receivedAt:new Date().toISOString(),observationId:f.observationId,revisionId:f.revisionId,unavailable:false,fact:f});
 page={schemaVersion:1,contract:'catalog.spatial-facts.v1',through,nextAfter:++sequence,hasMore:true,items:[item(first,sequence)]};
 assert.equal(await importer.receivePage(),true);assert.equal(await importer.materialize(),0);
 assert.equal((await pool.query('SELECT 1 FROM rockdev.boulders WHERE id=$1',[catalogRecordId(source,'paged')])).rowCount,0);
 page={...page,hasMore:false,items:[]};
 await assert.rejects(()=>importer.receivePage(),/invalid_cursor/);
 assert.equal(Number((await pool.query('SELECT after_sequence FROM rockdev.catalog_import_state')).rows[0].after_sequence),sequence);
 const restarted=new CatalogSourceImporter(pool,'https://rockdb.example.test/api','fixture-token');
 page={schemaVersion:1,contract:'catalog.spatial-facts.v1',through,nextAfter:++sequence,hasMore:false,items:[item(last,sequence)]};
 globalThis.fetch=async input=>{const request=new URL(String(input));assert.equal(request.searchParams.get('through'),String(through));assert.equal(request.searchParams.get('after'),String(start+1));return new Response(JSON.stringify(page));};
 await restarted.receivePage();await restarted.materialize();
 globalThis.fetch=servesFixture;
 assert.deepEqual((await pool.query('SELECT name,notes FROM rockdev.boulders WHERE id=$1',[catalogRecordId(source,'paged')])).rows[0],{name:'Before the watermark',notes:'Complete after restart'});
});
test('independent imported positives use measured point-cloud features and fixed geographic holdouts',async()=>{
 const fixture=new pg.Pool({connectionString:url,max:1});
 try{
  const scanner=discoveryDigest(randomUUID()),job=randomUUID(),water=randomUUID();
  await fixture.query(`UPDATE rockdev.geographic_search_snapshots SET active=false WHERE active`);
  await fixture.query(`INSERT INTO rockdev.geographic_search_snapshots(snapshot_id,source_url,source_sha256,snapshot_at,license,attribution,coverage,entry_count,active)
   VALUES($1,'https://fixture.invalid/water',$2,clock_timestamp(),'Fixture','Catalog integration fixture','{"state":"READY"}',0,true)`,[water,scanner]);
  await fixture.query(`INSERT INTO rockdev.discovery_water_snapshots(snapshot_id,source_sha256,receipt,territories)
   VALUES($1,$2,'{"contract":"topomare.rockdev.osm-geographic-extraction.v6","counts":{"invalidWaterGeometry":0,"waterAreas":0}}',ARRAY['MAINLAND'])`,[water,scanner]);
  await fixture.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
   VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(-110000,-210000,110000,210000,3763),4326)),$2,$2,$3,clock_timestamp())`,[randomUUID(),scanner,actor]);
  await fixture.query(`INSERT INTO rockdev.discovery_scanner_revisions(id,engine,label,implementation_sha256,first_seen_at,provenance)
   VALUES($1,'POINT_CLOUD_V1','Catalog integration fixture',$1,clock_timestamp(),'{}')`,[scanner]);
  await fixture.query(`UPDATE rockdev.discovery_processing_policy SET engine='POINT_CLOUD_V1',activated_at=clock_timestamp(),activation_receipt=$1`,[{scannerRevision:scanner}]);
  await fixture.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
   VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,scanner,{terrain:{source:{sourceId:'catalog-integration-fixture',nativeCrs:'EPSG:3763',format:'LAS_LAZ'},cell:{bounds:[-100000,-200000,100000,200000]}},configuration:{engine:'POINT_CLOUD_V1',scannerRevision:scanner}}]);
  const points=new Map<string,[number,number]>();
  for(let i=0;points.size<3&&i<20;i++){const x=-51000+i*2000,y=-99000;points.set(pointFeedbackPartition(x,y).partition,[x,y]);}
  points.set('BUFFER',[-51950,-99000]);
  assert.deepEqual([...points.keys()].sort(),['BUFFER','TEST','TRAIN','VALIDATION']);
  const rows:Array<{object:string;point:any;part:string;candidate:string}>=[];
  for(const [part,[x,y]] of points){
   const object=randomUUID(),candidate=randomUUID(),subject=`lidar-${part}`;
   const location=(await fixture.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point($1,$2),3763),4326),15)::jsonb g',[x,y])).rows[0].g;
   const payload={score:.5,measurementStatus:{contract:'topomare.rockdev.point-measurement-status.v2',height:'ESTIMATED',base:'UNRESOLVED',extent:'RESOLVED',attachment:'UNKNOWN',material:'ROCK_SUPPORTED'},
    metrics:{prominenceMetres:8,heightMetres:8,faceSlopeDegrees:65,baseMeanSlopeDegrees:3,baseP90SlopeDegrees:4,baseMaxStepMetres:.1},
    pointEvidence:{surfacePoints:100,facePoints:40,supportedProfiles:10,competingClassFraction:0,multipleReturnFraction:0,medianPlanarity:.5,medianScattering:.05,elongation:1},base:null,geology:{},geologicalGate:{decision:'NO_VETO'},exclusionReasons:[]};
   await fixture.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,'BOULDER',ST_GeomFromGeoJSON($2),ST_Buffer(ST_GeomFromGeoJSON($2)::geography,2)::geometry)`,[object,JSON.stringify(location)]);
   await fixture.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
    SELECT $1,$2,$3,$1::uuid::text,'BOULDER','LIDAR','POINT_CLOUD_V1','catalog-integration-fixture',$4,location,footprint,.5,$5,false FROM rockdev.discovery_objects WHERE id=$2`,[candidate,object,job,scanner,payload]);
   const value=spatial(subject);value.normalized!.geometry=location;
   const point=fact(subject,'boulder','spatial_observation',value);await deliver([point]);
   rows.push({object,point,part,candidate});
  }
  const c=await pool.connect();try{await c.query('BEGIN');await applyUseFeedback(c,{scene(){throw Error('Must not fabricate raster features');}} as never,512);await c.query('COMMIT');}finally{c.release();}
  for(const row of rows){
   const example=(await pool.query('SELECT * FROM rockdev.discovery_point_examples WHERE candidate_id=$1',[row.candidate])).rows[0];
   assert.ok(example,`imported ${row.part} observation contributes point-cloud evidence`);
   assert.equal(example.object_id,row.object);assert.equal(example.partition,row.part);assert.equal(example.presence,true);
   assert.equal(example.feature_schema,'point-measurements-v2');assert.equal(example.features.length,10);
   assert.equal(example.source_sha256,scanner);
  }
  const train=rows.find(row=>row.part==='TRAIN')!;await withdraw([train.point]);
  assert.equal((await pool.query(`SELECT 1 FROM rockdev.discovery_point_examples e JOIN rockdev.discovery_effective_observations o ON o.id=e.observation_id WHERE e.candidate_id=$1`,[train.candidate])).rowCount,0);
  const derived=fact('scanner-derived','boulder','spatial_observation',spatial('scanner-derived'));derived.derivation.scannerDerived=true;await deliver([derived]);
  const correction=fact('scanner-derived','boulder','spatial_observation',spatial('scanner-derived'),derived);await deliver([correction]);
  const derivedId=catalogRecordId(source,'scanner-derived');
  assert.equal((await pool.query('SELECT scanner_derived FROM rockdev.catalog_source_bindings WHERE record_id=$1',[derivedId])).rows[0].scanner_derived,true);
  assert.equal((await pool.query("SELECT 1 FROM rockdev.discovery_observations WHERE observation->>'placeId'=$1 AND method='CATALOG_SOURCE'",[derivedId])).rowCount,1,
   'an independent source correction can establish a place whose earlier coordinates came from the scanner');
 // A guide split into files states one area in each; they share it, and sectors from each sit under it.
 const secondFile=randomUUID(),relationFor=(child:string,kind:string,target:string)=>fact(child,kind,'subject_relation',{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:target});
 await deliver([fact('guide-area','area','name','Malveira'),fact('guide-s1','sector','name','Obelix'),relationFor('guide-s1','sector','guide-area')]);
 await deliver([fact('guide-area-2','area','name','malveira'),fact('guide-s2','sector','name','Vivendas'),relationFor('guide-s2','sector','guide-area-2')],secondFile);
 const areas=(await pool.query("SELECT id FROM rockdev.development_place_containers WHERE kind='AREA' AND lower(name)='malveira' AND tombstoned_at IS NULL")).rows;
 assert.equal(areas.length,1,'one area for the guide');
 const parents=(await pool.query("SELECT name,parent_id FROM rockdev.development_place_containers WHERE kind='SECTOR' AND name IN ('Obelix','Vivendas') ORDER BY name")).rows;
 assert.deepEqual(parents.map(row=>row.parent_id),[areas[0].id,areas[0].id],'sectors from both files sit under it');
 }finally{await fixture.end();}
});

test('approximate guidebook positions become area evidence, and withdrawal removes that evidence',async()=>{
 const value=spatial('area-learning-boulder');value.positionalUncertainty={horizontalMetres:1000,confidenceLevel:.9,method:'Printed search radius'};
 const position=fact('area-learning-boulder','boulder','spatial_observation',value);
 await deliver([fact('area-learning-boulder','boulder','name','Approximate guidebook boulder'),position]);
 const place=catalogRecordId(source,'area-learning-boulder');
 const evidence=(await pool.query('SELECT active,support FROM rockdev.discovery_area_learning_evidence WHERE place_id=$1',[place])).rows[0];
 assert.equal(evidence.active,true);assert.equal(evidence.support.region.radiusMetres,1000);
 assert.equal(evidence.support.instanceLabels,'UNKNOWN');
 assert.equal((await pool.query("SELECT 1 FROM rockdev.discovery_observations WHERE method='CATALOG_SOURCE' AND observation->>'placeId'=$1",[place])).rowCount,0);
 await withdraw([position]);
 assert.equal((await pool.query('SELECT active FROM rockdev.discovery_area_learning_evidence WHERE place_id=$1',[place])).rows[0].active,false);
 assert.equal((await pool.query("SELECT 1 FROM rockdev.discovery_observations WHERE observation->>'placeId'=$1 AND presence='ABSENT'",[place])).rowCount,0);
});

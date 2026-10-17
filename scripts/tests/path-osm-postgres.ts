import assert from 'node:assert/strict';
import {readFile,writeFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {readMigrationFiles} from '../migration-files.js';
import * as C from '@topomare/rockdev-contracts';
import {RockdevTrailService} from '../../services/api/src/rockdev/trail-service.js';
import {retainPathSections} from '../../services/api/src/rockdev/path-section-service.js';
import {OsmContributionService} from '../../services/api/src/rockdev/osm-contribution-service.js';
import {OsmClient} from '../../services/api/src/rockdev/osm-client.js';
const url=process.env.ROCKDEV_PATH_FIXTURE_DATABASE_URL;
assert.equal(url,'postgresql://path_fixture:path-fixture-only@127.0.0.1:55493/rockdev');
const pool=new pg.Pool({connectionString:url,max:4});
try{
 assert.equal((await pool.query('select current_user')).rows[0].current_user,'path_fixture');
 const exists=(await pool.query("SELECT to_regclass('rockdev.schema_migrations') AS value")).rows[0].value;
 if(!exists){const source=await readFile('scripts/integration-test.sh','utf8'),sql=source.slice(source.indexOf('REVOKE CONNECT, CREATE, TEMPORARY'),source.indexOf('\nSQL\n'));
  await pool.query(sql);}
 let count=0;
 for(const migration of await readMigrationFiles()){
  if(exists&&(await pool.query('SELECT 1 FROM rockdev.schema_migrations WHERE version=$1',[migration.version])).rowCount){count++;continue;}
  if(migration.version.startsWith('236_'))await pool.query(await readFile('scripts/tests/migration-boundary-fixture.sql','utf8'));
  await pool.query('BEGIN');try{await pool.query(migration.sql);await pool.query('INSERT INTO rockdev.schema_migrations(version,sha256) VALUES($1,$2)',[migration.version,migration.sha256]);await pool.query('COMMIT');count++;}
  catch(e){await pool.query('ROLLBACK');throw Error(migration.version,{cause:e});}
 }
 const actor=randomUUID(),at=new Date().toISOString(),trailId=randomUUID(),service=new RockdevTrailService(pool);
 const coordinates:[number,number][]=[[-9,38],[-8.999,38.001]];
 const create={trailId,mutationId:randomUUID(),observedAt:at,notes:'',difficulty:null,geometry:{type:'LineString',coordinates}};
 const trail=(await service.create(actor,create)).record;assert.equal(trail.name,'Unknown locality trail 1');assert.deepEqual(await service.create(actor,create),{mutationId:create.mutationId,record:trail});
 let revised=(await service.update(actor,trailId,{...C.trailFields(trail),name:'Named path',mutationId:randomUUID(),observedAt:at,expectedRevision:1})).record;
 const {name:_name,...unnamedPatch}=C.trailFields(revised);
 revised=(await service.update(actor,trailId,{...unnamedPatch,mutationId:randomUUID(),observedAt:at,expectedRevision:2})).record;assert.equal(revised.name,'Named path');
 revised=(await service.update(actor,trailId,{...C.trailFields(revised),name:' ',mutationId:randomUUID(),observedAt:at,expectedRevision:3})).record;assert.equal(revised.name,trail.name);
 const segmentId=randomUUID(),section:C.ApproachSection={mode:'FREE',coordinates,path:{schemaVersion:1,segmentId,revision:1,classification:'PHYSICAL_PATH',
  sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:at}],evidence:{method:'GPS',surveyedAt:at.slice(0,10),observerUserId:actor,notes:'private',photoIds:[]},attributes:{highway:'path'},derivedFrom:[]}};
 const owner={kind:'APPROACH' as const,id:randomUUID(),revision:1},mutation=randomUUID();
 const retain=async()=>{const db=await pool.connect();try{await db.query('BEGIN');await retainPathSections(db,actor,mutation,[section],owner);await db.query('COMMIT');}catch(e){await db.query('ROLLBACK');throw e;}finally{db.release();}};
 await Promise.all([retain(),retain()]);assert.equal((await pool.query('SELECT count(*) FROM rockdev.path_segment_revisions WHERE segment_id=$1',[segmentId])).rows[0].count,'1');
 assert.equal((await service.get(segmentId)).name,'Unknown locality trail 2');
 const db=await pool.connect();try{await db.query('BEGIN');const other={...section,path:{...section.path!,segmentId:randomUUID()}};
  await retainPathSections(db,actor,randomUUID(),[other],{...owner,id:randomUUID()});await db.query('ROLLBACK');assert.equal((await pool.query('SELECT count(*) FROM rockdev.authored_trails WHERE id=$1',[other.path.segmentId])).rows[0].count,'0');}finally{db.release();}
 let uploads=0,conflict=false,loseAck=false;const fetcher:typeof fetch=async(input,init)=>{const path=new URL(String(input)).pathname;
  if(path.endsWith('/map.json'))return new Response(JSON.stringify({elements:conflict?[{type:'node',id:44,version:2,lat:38,lon:-9}]:[]}),{headers:{'content-type':'application/json'}});
  if(path.endsWith('/changeset/create'))return new Response('789');
  if(path.endsWith('/upload')){uploads++;if(loseAck)throw Error('Synthetic lost acknowledgement');return new Response('<diffResult><node old_id="-1" new_id="101" new_version="1"/><node old_id="-2" new_id="102" new_version="1"/><way old_id="-3" new_id="103" new_version="1"/></diffResult>');}
  if(path.endsWith('/download'))return new Response('<osmChange><create><node id="101" version="1" lat="38" lon="-9"/><node id="102" version="1" lat="38.001" lon="-8.999"/><way id="103" version="1"><nd ref="101"/><nd ref="102"/><tag k="highway" v="path"/></way></create></osmChange>');
  if(path.endsWith('/close'))return new Response('');throw Error('Unexpected fixture URL '+path);
 };
 const osm=new OsmContributionService(pool,new OsmClient('https://master.apis.dev.openstreetmap.org',fetcher),true);
 let candidate=await osm.proposeSegment(actor,segmentId,1);assert.equal(candidate.state,'READY');
 candidate=await osm.prepare(actor,candidate.id,{expectedRevision:candidate.revision,comment:'Surveyed a synthetic fixture path',publicRelease:true,target:null,junctions:[],tagChanges:{}});
 candidate=await osm.approve(actor,candidate.id,candidate.revision,candidate.review!.approvalSha256);conflict=true;
 const lease=()=>({accessToken:'synthetic-fixture-token-only',origin:'https://master.apis.dev.openstreetmap.org',osmUserId:'42',actorUserId:actor,approvalSha256:candidate.review!.approvalSha256,expiresAt:new Date(Date.now()+60000).toISOString()});
 await assert.rejects(osm.publish(actor,candidate.id,candidate.revision,candidate.review!.approvalSha256,lease()),/changed/);assert.equal(uploads,0);conflict=false;loseAck=true;
 candidate=await osm.publish(actor,candidate.id,candidate.revision,candidate.review!.approvalSha256,lease());assert.equal(candidate.state,'UNCERTAIN');assert.equal(uploads,1);
 await assert.rejects(osm.publish(actor,candidate.id,candidate.revision,candidate.review!.approvalSha256,lease()),/Approve/);assert.equal(uploads,1);
 candidate=await osm.reconcile(actor,candidate.id,candidate.revision,candidate.review!.approvalSha256,lease());assert.equal(candidate.state,'PUBLISHED');assert.equal(uploads,1);
 assert.deepEqual(candidate.publishedObject,{origin:'https://master.apis.dev.openstreetmap.org',type:'way',id:103,version:1,changesetId:'789'});
 await assert.rejects(osm.approve(actor,candidate.id,candidate.revision,candidate.review!.approvalSha256),/fresh review/);
 assert.equal((await osm.get(candidate.id)).state,'PUBLISHED');assert.equal(uploads,1);
 assert.equal((await pool.query('SELECT count(*) FROM rockdev.osm_candidate_events WHERE candidate_id=$1',[candidate.id])).rows[0].count,'7');
 await assert.rejects(pool.query('DELETE FROM rockdev.path_segment_revisions WHERE segment_id=$1',[segmentId]));
 console.log(JSON.stringify({passed:true,migrations:count,checks:['stable automatic names, clearing and omitted patches','exact replay','concurrent section reuse creates one trail','transaction rollback retains no partial trails','upstream conflict prevents upload','lost acknowledgement reconciles without replay','immutable revisions and events']}));
}finally{await pool.end();}

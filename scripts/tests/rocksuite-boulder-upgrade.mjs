// Run against the isolated database at migration 412, before applying 413.
import {readFile} from 'node:fs/promises';
import {randomUUID,createHash} from 'node:crypto';
import assert from 'node:assert/strict';
import pg from 'pg';
const connectionString=(await readFile(process.env.ROCKDEV_DATABASE_URL_FILE,'utf8')).trim();
const target=new URL(connectionString);
assert.equal(target.hostname,'127.0.0.1');assert.equal(target.pathname,'/rockdev');
const db=new pg.Client({connectionString});await db.connect();
const object=randomUUID(),candidate=randomUUID(),job=randomUUID();
const sha=createHash('sha256').update(job).digest('hex');
try{
 assert.equal((await db.query("SELECT count(*)::int n FROM rockdev.schema_migrations WHERE version='413_rocksuite_climbs_and_boulders.sql'")).rows[0].n,0);
 await db.query('BEGIN');
 await db.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at)
  VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp())`,[job,sha,{configuration:{policyVersion:job},terrain:{source:{sourceId:job,nativeCrs:'EPSG:3763'},cell:{bounds:[30720,-25088,31232,-24576]}}}]);
 await db.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
  VALUES($1,'LOW_CLIFF',ST_Transform(ST_SetSRID(ST_Point(30801.5,-24998.5),3763),4326),ST_Transform(ST_MakeEnvelope(30800,-25000,30803,-24997,3763),4326))`,[object]);
 const payload={score:.7,base:null,sourceFace:null,reasonCodes:[],reviewFlags:[],metrics:{heightMetres:3,faceSlopeDegrees:60},geology:{},geologicalGate:{decision:'NO_VETO'},exclusionReasons:[]};
 await db.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
  SELECT $1::uuid,id,$3::uuid,$1::text,'LOW_CLIFF','LIDAR','GEOMETRY',$3::text,$4,location,footprint,.7,$5,false
  FROM rockdev.discovery_objects WHERE id=$2`,[candidate,object,job,sha,payload]);
 const retained=(await db.query('SELECT * FROM rockdev.discovery_candidates WHERE id=$1',[candidate])).rows[0];
 await db.query(await readFile(new URL('../../db/migrations/413_rocksuite_climbs_and_boulders.sql',import.meta.url),'utf8'));
 const rows=(await db.query('SELECT id,object_id,kind FROM rockdev.discovery_candidate_base_read($1::uuid[])',[[object]])).rows;
 assert.deepEqual(rows,[{id:candidate,object_id:object,kind:'BOULDER'}]);
 await db.query('SET LOCAL ROLE rockdev_api');
 assert.equal((await db.query("SELECT rockdev.current_physical_kind('LOW_CLIFF') kind")).rows[0].kind,'BOULDER');
 await db.query('RESET ROLE');
 assert.deepEqual((await db.query('SELECT * FROM rockdev.discovery_candidates WHERE id=$1',[candidate])).rows[0],retained);
 assert.equal((await db.query('SELECT rockdev.current_physical_kind(initial_kind) kind FROM rockdev.discovery_objects WHERE id=$1',[object])).rows[0].kind,'BOULDER');
 await db.query('SAVEPOINT refused');
 await assert.rejects(db.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
  SELECT $1,'LOW_CLIFF',location,footprint FROM rockdev.discovery_objects WHERE id=$2`,[randomUUID(),object]),/current physical kind is BOULDER/);
 await db.query('ROLLBACK TO SAVEPOINT refused');
 console.log('Retained low-cliff identity, payload, current boulder projection and retired write rejection passed');
}finally{await db.query('ROLLBACK');await db.end();}

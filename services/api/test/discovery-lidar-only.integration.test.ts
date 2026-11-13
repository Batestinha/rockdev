import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import type {PoolClient} from "pg";
import {describe,expect,it,vi} from "vitest";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {discoveryDigest} from "../src/rockdev/discovery-support.js";
import {DiscoveryService} from "../src/rockdev/discovery-service.js";
import {DiscoveryMapIndex,locateMapAreas} from "../src/rockdev/discovery-map-index.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,sha="a".repeat(64);
type Scan={id:string;source:string;modality:"LIDAR"|"VISUAL"};
async function scan(c:PoolClient,source:string,options:{modality?:"LIDAR"|"VISUAL";cell?:number;complete?:boolean;older?:boolean;model?:string}={}):Promise<Scan> {
  const id=randomUUID(),modality=options.modality??"LIDAR",x=options.cell??30720;
  const payload={configuration:{policyVersion:`fixture-${id}`},
    [modality==="LIDAR"?"terrain":"imagery"]:{source:{sourceId:source,nativeCrs:"EPSG:3763"},cell:{bounds:[x,-25088,x+512,-24576]}},
    ...(options.model?{models:{[modality==="LIDAR"?"lidar":"visual"]:{sha256:options.model}}}:{})};
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at,queued_at)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND',$4,CASE WHEN $4='COMPLETED' THEN clock_timestamp() END,
      clock_timestamp()-CASE WHEN $5 THEN interval '1 day' ELSE interval '0 days' END)`,
    [id,discoveryDigest(id),JSON.stringify(payload),options.complete===false?"RUNNING":"COMPLETED",options.older??false]);
  return {id,source,modality};
}
async function proposal(c:PoolClient,job:Scan,options:{id?:string;objectId?:string;engine?:string;kind?:string;x?:number;height?:number|null|string;omitHeight?:boolean;qualifiedLowCliff?:boolean}={}) {
  const id=options.id??randomUUID(),objectId=options.objectId??randomUUID(),kind=options.kind??"BOULDER",x=options.x??30800;
  if(!options.objectId) await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
    VALUES($1,$2,ST_Transform(ST_SetSRID(ST_MakePoint($3+1.5,-24998.5),3763),4326),
      ST_Transform(ST_MakeEnvelope($3,-25000,$3+3,-24997,3763),4326))`,[objectId,kind,x]);
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,
    location,footprint,score,payload,excluded)
    SELECT $1::uuid,id,$3,$1::uuid::text,$4,$5,$6,$7,$8,location,footprint,.7,$9,false FROM rockdev.discovery_objects WHERE id=$2`,
    [id,objectId,job.id,kind,job.modality,options.engine??(job.modality==="LIDAR"?"GEOMETRY":"OWL_VIT"),job.source,sha,
      JSON.stringify({score:.7,base:options.qualifiedLowCliff?{}:null,sourceFace:null,reasonCodes:[],reviewFlags:[],
        metrics:{heightUncertaintyMetres:null,faceSlopeDegrees:options.qualifiedLowCliff?50:null,baseMeanSlopeDegrees:options.qualifiedLowCliff?5:null,
          baseP90SlopeDegrees:options.qualifiedLowCliff?7:null,baseMaxStepMetres:options.qualifiedLowCliff ? 0.2 : null,
          prominenceMetres:null,areaSquareMetres:9,...(options.omitHeight?{}:{heightMetres:options.height===undefined?3:options.height})},
        geology:{lithologies:[],contexts:[],behavior:[],composition:"UNSPECIFIED",coverage:"MISSING",conflictingObjectEvidence:false},
        geologicalGate:{decision:"NO_VETO",scoreContribution:0,reasonCodes:[],evidenceIds:[]},exclusionReasons:[]})]);
  return {id,objectId};
}
async function observe(c:PoolClient,objectId:string,presence:"PRESENT"|"ABSENT"|"UNCERTAIN",kind="BOULDER") {
  const id=randomUUID();
  await c.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
    VALUES($1,$2,1,$3,$4,$5,$6,'TERRAIN',clock_timestamp())`,[id,objectId,randomUUID(),discoveryDigest(id),JSON.stringify({kind,presence}),presence]);
  return id;
}
async function current(c:PoolClient,source:string) {
  return (await c.query<{id:string}>("SELECT id FROM rockdev.discovery_current_evidence WHERE source_id=$1 ORDER BY id",[source])).rows.map(r=>r.id).sort();
}

describe.skipIf(!file)('LiDAR-only discovery cutover and Arrabida removal',()=>{
  it('cancels image admission and revival while retaining completed historical receipts',async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const image=await scan(c,randomUUID(),{modality:'VISUAL',complete:false});
      expect((await c.query('SELECT state,failure_code,rockdev.scanning_job_allowed(j) allowed FROM rockdev.discovery_jobs j WHERE id=$1',[image.id])).rows[0])
        .toEqual({state:'CANCELLED',failure_code:'SCANNER_POLICY_REPLACED',allowed:false});
      await c.query('SAVEPOINT revive');
      await expect(c.query("UPDATE rockdev.discovery_jobs SET state='QUEUED' WHERE id=$1",[image.id])).rejects.toThrow('immutable');
      await c.query('ROLLBACK TO SAVEPOINT revive');
      expect((await c.query('SELECT state FROM rockdev.discovery_jobs WHERE id=$1',[image.id])).rows[0]!.state).toBe('CANCELLED');
      const historical=await scan(c,randomUUID(),{modality:'VISUAL'}),candidate=await proposal(c,historical);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_candidates WHERE id=$1',[candidate.id])).rows[0]!.n).toBe(1);
      expect(await current(c,historical.source)).toEqual([]);
      expect((await c.query('SELECT id FROM rockdev.discovery_current_evidence_read($1)',[[candidate.objectId]])).rows).toEqual([]);
    });
  });
  it('uses the official polygon including holes and edges, and removes candidates from every active read',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const boundary=randomUUID(),source=randomUUID(),job=await scan(c,source),inside=await proposal(c,job,{x:30800}),outside=await proposal(c,job,{x:31400}),edge=await proposal(c,job,{x:30998.5}),hole=await proposal(c,job,{x:30900});
      await c.query("INSERT INTO rockdev.discovery_boundary_imports(id,dataset,source_url,status,expected_features,sha256) VALUES($1,'ARRABIDA','https://fixture.invalid/official-park','IMPORTING',1,$2)",[boundary,sha]);
      await c.query(`INSERT INTO rockdev.discovery_boundary_features(import_id,feature_id,properties,geometry) VALUES($1,'park','{}',ST_Multi(ST_Transform(ST_Difference(ST_MakeEnvelope(30700,-25100,31000,-24800,3763),ST_MakeEnvelope(30850,-25050,30950,-24950,3763)),4326)))`,[boundary]);
      await c.query(`INSERT INTO rockdev.discovery_boundary_pages(import_id,page_key,source_url,sha256,identifiers,feature_count,acquired_at) VALUES($1,'page','https://fixture.invalid/official-park',$2,'["park"]',1,clock_timestamp())`,[boundary,sha]);
      await c.query("UPDATE rockdev.discovery_boundary_imports SET status='COMPLETE' WHERE id=$1",[boundary]);
      await c.query(`INSERT INTO rockdev.discovery_boundary_snapshots(id,dataset,name,sha256,feature_count,metadata,geometry)
        VALUES($1,'ARRABIDA','Official park fixture',$2,1,'{}',ST_Multi(ST_Transform(ST_Difference(ST_MakeEnvelope(30700,-25100,31000,-24800,3763),ST_MakeEnvelope(30850,-25050,30950,-24950,3763)),4326)))`,[boundary,sha]);
      const migration=await readFile(new URL('../../../db/migrations/230_arrabida_candidate_removal.sql',import.meta.url),'utf8');
      await c.query(migration.slice(migration.indexOf('DO $$'),migration.indexOf('END $$;')+7));
      expect((await c.query('SELECT object_id FROM rockdev.discovery_candidate_removals ORDER BY object_id')).rows.map(r=>r.object_id).sort()).toEqual([outside.objectId,hole.objectId].sort());
      expect(await current(c,source)).toEqual([inside.id,edge.id].sort());
      expect((await c.query('SELECT id FROM rockdev.discovery_current_evidence_read($1)',[[inside.objectId,outside.objectId,edge.objectId,hole.objectId]])).rows.map(r=>r.id).sort()).toEqual([inside.id,edge.id].sort());
      const service=new DiscoveryService(pool);
      expect(await service.candidate(outside.id)).toBeUndefined();
      const page=await service.map({west:-10,south:37,east:-6,north:42,includeExcluded:'true',limit:100});
      expect(page.candidates.map(r=>r.candidateId).sort()).toEqual([inside.id,edge.id].sort());
      const index=new DiscoveryMapIndex(pool,locateMapAreas,Date.now,async()=>{});
      const bounds={west:-10,south:36,east:-6,north:43,zoom:4,includeExcluded:'true'};
      expect((await index.summary(bounds)).total).toBe(2);
      await vi.waitFor(async()=>expect((await index.summary(bounds)).exact).toBe(true));
      const summary=await index.summary(bounds);
      expect(summary.total).toBe(2);expect(summary.areas).toContainEqual({id:'country:PT',country:'country:PT',count:2});
      const detail=await index.summary({...bounds,south:37,north:42},service.mapObjects.bind(service));
      expect(detail.candidates?.map(r=>r.candidateId).sort()).toEqual(page.candidates.map(r=>r.candidateId).sort());
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_candidates WHERE source_id=$1',[source])).rows[0]!.n).toBe(4);
    });
  });
});

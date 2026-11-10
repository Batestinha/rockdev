import {randomUUID} from "node:crypto";
import type {PoolClient} from "pg";
import {describe,expect,it} from "vitest";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {discoveryDigest} from "../src/rockdev/discovery-support.js";
import {DiscoveryService} from "../src/rockdev/discovery-service.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,sha="a".repeat(64);
// One LiDAR scan of the 512 m cells x=60 and x=61 at y=-49 (EPSG:3763), with one boulder candidate in each.
async function scan(c:PoolClient){
  const id=randomUUID(),source=randomUUID();
  const payload={configuration:{policyVersion:`fixture-${id}`},terrain:{source:{sourceId:source,nativeCrs:"EPSG:3763"},cell:{bounds:[30720,-25088,31744,-24576]}}};
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at,queued_at)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND','COMPLETED',clock_timestamp(),clock_timestamp())`,[id,discoveryDigest(id),JSON.stringify(payload)]);
  return {id,source};
}
async function candidate(c:PoolClient,job:{id:string;source:string},x:number){
  const id=randomUUID(),objectId=randomUUID();
  await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
    VALUES($1,'BOULDER',ST_Transform(ST_SetSRID(ST_MakePoint($2+1.5,-24998.5),3763),4326),ST_Transform(ST_MakeEnvelope($2,-25000,$2+3,-24997,3763),4326))`,[objectId,x]);
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,location,footprint,score,payload,excluded)
    SELECT $1::uuid,id,$3,$1::uuid::text,'BOULDER','LIDAR','GEOMETRY',$4,$5,location,footprint,.7,$6,false FROM rockdev.discovery_objects WHERE id=$2`,
    [id,objectId,job.id,job.source,sha,JSON.stringify({score:.7,base:null,sourceFace:null,reasonCodes:[],reviewFlags:[],
      metrics:{heightMetres:3,heightUncertaintyMetres:null,faceSlopeDegrees:null,baseMeanSlopeDegrees:null,baseP90SlopeDegrees:null,baseMaxStepMetres:null,prominenceMetres:null,areaSquareMetres:9},
      geology:{lithologies:[],contexts:[],behavior:[],composition:"UNSPECIFIED",coverage:"MISSING",conflictingObjectEvidence:false},
      geologicalGate:{decision:"NO_VETO",scoreContribution:0,reasonCodes:[],evidenceIds:[]},exclusionReasons:[]})]);
  return {id,objectId};
}

describe.skipIf(!file)('detector review map and canary cells',()=>{
  it('hides candidates in a NEGATIVE canary cell from review and keeps known-boulder canary candidates',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const job=await scan(c),negative=await candidate(c,job,30800),known=await candidate(c,job,31400);
      const cells=(await c.query<{x:number;y:number}>(`SELECT floor(ST_X(ST_Transform(location,3763))/512)::int x,floor(ST_Y(ST_Transform(location,3763))/512)::int y
        FROM rockdev.discovery_candidates WHERE id=ANY($1::uuid[]) ORDER BY ST_X(ST_Transform(location,3763))`,[[negative.id,known.id]])).rows;
      expect(cells).toEqual([{x:60,y:-49},{x:61,y:-49}]);
      await c.query(`INSERT INTO rockdev.discovery_canary_cells(cell_x,cell_y,kind,note) VALUES(60,-49,'NEGATIVE','fixture: boulder-free control'),(61,-49,'KNOWN_BOULDERS','fixture')`);
      await c.query('SET LOCAL ROLE rockdev_api');
      const shown=(await new DiscoveryService(pool).map({west:-10,south:37,east:-6,north:42})).candidates.map(row=>row.candidateId);
      expect(shown).toContain(known.id);
      expect(shown).not.toContain(negative.id);
      // Still measured: the candidate stays in the database for the health card and statistics.
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_candidates WHERE id=$1',[negative.id])).rows[0]!.n).toBe(1);
    });
  },30_000);
});

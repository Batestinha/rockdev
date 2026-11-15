import {randomUUID} from 'node:crypto';
import {readFile} from 'node:fs/promises';
import {describe,it,expect} from 'vitest';
import pg from 'pg';
import {CreationSnapshotSchema,planOpportunityBackfill,applyOpportunityBackfill,backfillProvenance} from '../src/rockdev/opportunity-backfill.js';
const url=process.env.OPPORTUNITY_BACKFILL_TEST_DATABASE_URL;
const square={type:'Polygon',coordinates:[[[-2,-2],[2,-2],[2,2],[-2,2],[-2,-2]]]};
const moved={type:'Polygon',coordinates:[[[8,8],[12,8],[12,12],[8,12],[8,8]]]};
describe.skipIf(!url)('historical area backfill on isolated PostGIS',()=>{
  it('preserves historical boundaries and source evidence, exclusions, multiple origins and idempotency',async()=>{
    const parsed=new URL(url!);
    if(parsed.hostname!=='database-test'||parsed.pathname!=='/opportunity_backfill_test')throw Error('Dedicated disposable test database required');
    const pool=new pg.Pool({connectionString:url,max:1}),c=await pool.connect();
    try{
      await c.query(`CREATE EXTENSION IF NOT EXISTS postgis; CREATE SCHEMA rockdev;
        CREATE TABLE rockdev.climbing_cache(id text PRIMARY KEY,available boolean,record jsonb);
        CREATE TABLE rockdev.discovery_candidates(id uuid PRIMARY KEY,object_id uuid,kind text,payload jsonb,
          source_sha256 text,created_at timestamptz,excluded boolean DEFAULT false,location geometry(Point,4326),footprint geometry(Polygon,4326));
        CREATE INDEX candidate_footprint ON rockdev.discovery_candidates USING gist(footprint);
        CREATE TABLE rockdev.discovery_candidate_removals(object_id uuid PRIMARY KEY);
        CREATE FUNCTION rockdev.discovery_effective_candidate_read(uuid[]) RETURNS SETOF rockdev.discovery_candidates
          LANGUAGE sql AS 'SELECT DISTINCT ON(object_id) * FROM rockdev.discovery_candidates WHERE object_id=ANY($1) ORDER BY object_id,created_at DESC,id DESC';
        CREATE TABLE rockdev.discovery_objects(id uuid PRIMARY KEY);
        CREATE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql AS
          'BEGIN RAISE EXCEPTION ''immutable evidence''; END';
        CREATE TABLE rockdev.discovery_place_reviews(object_id uuid,place_id uuid,place_kind text);
        CREATE TABLE rockdev.cliff_candidate_reviews(object_id uuid,place_id uuid);
        CREATE TABLE rockdev.discovery_place_matches(object_id uuid,boulder_id uuid);
        CREATE TABLE rockdev.discovery_place_match_retirements(object_id uuid);`);
      // Exercise the deployed receipt/outbox migration and its immutable triggers.
      await c.query(await readFile(process.env.OPPORTUNITY_BACKFILL_TEST_MIGRATION!, 'utf8'));
      const add=async(objectId:string,createdAt:string,shape= square,kind='SCOUTING_AREA',source='a')=>{
        const id=randomUUID();await c.query('INSERT INTO rockdev.discovery_objects VALUES($1) ON CONFLICT DO NOTHING',[objectId]);
        await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,kind,payload,source_sha256,created_at,location,footprint)
          VALUES($1,$2,$3,$4,$5,$6,ST_SetSRID(ST_MakePoint(0,0),4326),ST_SetSRID(ST_GeomFromGeoJSON($7),4326))`,
          [id,objectId,kind,JSON.stringify({pipeline:'OSM_FEATURES',origin:{label:'Retained area',recordUrl:null}}),source.repeat(64),createdAt,JSON.stringify(shape)]);return id;
      };
      const good=randomUUID(),old=await add(good,'2026-10-01T00:00:00Z');
      await add(good,'2026-11-13T00:00:00Z',square,'SCOUTING_AREA','b');
      await add(randomUUID(),'2026-11-13T00:00:00Z'); // later lead
      await add(randomUUID(),'2026-10-01T00:00:00Z',square,'BOULDER'); // direct
      await add(randomUUID(),'2026-10-01T00:00:00Z',{type:'Polygon',coordinates:[...square.coordinates,
        [[-.5,-.5],[-.5,.5],[.5,.5],[.5,-.5],[-.5,-.5]]]}); // hole
      const boundaryMoved=randomUUID();await add(boundaryMoved,'2026-10-01T00:00:00Z',moved);
      await add(boundaryMoved,'2026-11-13T00:00:00Z'); // later geometry cannot invent historical coverage
      const removed=randomUUID();await add(removed,'2026-10-01T00:00:00Z');
      await c.query('INSERT INTO rockdev.discovery_candidate_removals VALUES($1)',[removed]);
      const busted=randomUUID(),bustedCandidate=await add(busted,'2026-10-01T00:00:00Z');
      await c.query(`INSERT INTO rockdev.opportunity_consumptions(object_id,candidate_id,outcome,scope,target_kind,request_id,actor_id,evidence,request_sha256)
        VALUES($1,$2,'BUSTED','AREA','BOULDER',$3,'test','{}',$4)`,[busted,bustedCandidate,randomUUID(),'c'.repeat(64)]);
      const make=(kind='BOULDER')=>({id:randomUUID(),revision:1,kind,name:'Historical place',description:'',parentId:null,
        stage:'DEVELOPMENT_STARTED',visibility:'PUBLIC',generated:false,spatial:{point:{type:'Point',coordinates:[0,0]},footprint:null,
        horizontalUncertaintyMetres:null,precision:'UNKNOWN',evidenceIds:[]},sources:[],characteristics:[],media:[],establishment:[],grade:null,
        sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
      const one=make(),two=make(),archived=make(),cliff=make('CLIFF');
      for(const r of [one,two,archived,cliff])await c.query('INSERT INTO rockdev.climbing_cache VALUES($1,$2,$3)',
        [r.id,r!==archived,JSON.stringify({...r,revision:99,spatial:{...r.spatial,point:{type:'Point',coordinates:[10,10]}}})]);
      const snapshot=CreationSnapshotSchema.parse({contract:'rockexplorer.discovery-creations.v1',before:'2026-11-14T20:00:00Z',through:'10',examined:4,
        entries:[one,two,archived,cliff].map((record,i)=>({record,sequence:String(i+1),createdAt:'2026-11-06T00:00:00Z',originalSha256:'d'.repeat(64)}))});
      await c.query('BEGIN READ ONLY');
      const plan=await planOpportunityBackfill(c,snapshot,'e'.repeat(64));await c.query('COMMIT');
      expect(plan.matches).toHaveLength(2);expect(plan.opportunities).toBe(1);
      for(const m of plan.matches){expect(m.candidate.candidateId).toBe(old);expect(m.candidate.backfill.createdAt).toBe('2026-11-06T00:00:00Z');}
      expect((await c.query("SELECT count(*)::int n FROM rockdev.opportunity_consumptions WHERE outcome='SUCCEEDED'")).rows[0].n).toBe(0);
      c.release();
      expect(await applyOpportunityBackfill(pool,snapshot,plan,plan.planSha256)).toMatchObject({opportunitiesCreated:1,places:2});
      expect(await applyOpportunityBackfill(pool,snapshot,plan,plan.planSha256)).toMatchObject({opportunitiesCreated:0,existingOpportunityMatches:2});
      const verify=await pool.connect();
      try{
        const result=await backfillProvenance(verify,plan);expect(result.pending).toBe(2);expect(result.manifest.entries).toHaveLength(2);
        for(const e of result.manifest.entries)expect(e.origins).toEqual([expect.objectContaining({leadId:good,sourceCandidateId:old,sourceSha256:'a'.repeat(64)})]);
        expect((await verify.query('SELECT count(*)::int n FROM rockdev.opportunity_provenance_outbox')).rows[0].n).toBe(2);
        const replayPlan=await planOpportunityBackfill(verify,snapshot,'e'.repeat(64));expect(replayPlan.planSha256).toBe(plan.planSha256);
        await expect(verify.query('DELETE FROM rockdev.opportunity_consumptions WHERE object_id=$1',[good])).rejects.toThrow('immutable');
      }finally{verify.release();}
    }finally{if(!(c as unknown as {_released?:boolean})._released){try{c.release();}catch{ /* already released for writer */ }}await pool.end();}
  },60000);
});

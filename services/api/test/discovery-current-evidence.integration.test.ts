import {randomUUID} from "node:crypto";
import {readFile} from "node:fs/promises";
import type {PoolClient} from "pg";
import {describe,expect,it} from "vitest";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {discoveryDigest,discoveryUuid} from "../src/rockdev/discovery-support.js";
import {DiscoveryService} from "../src/rockdev/discovery-service.js";

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE,sha="a".repeat(64);
type Scan={id:string;source:string;modality:"LIDAR"|"VISUAL"};
async function scan(c:PoolClient,source:string,options:{modality?:"LIDAR"|"VISUAL";cell?:number;complete?:boolean;older?:boolean;model?:string;revision?:string}={}):Promise<Scan> {
  const id=randomUUID(),modality=options.modality??"LIDAR",x=options.cell??30720;
  const payload={configuration:{policyVersion:options.revision??'retained-evidence-fixture-v1'},
    [modality==="LIDAR"?"terrain":"imagery"]:{source:{sourceId:source,nativeCrs:"EPSG:3763"},cell:{bounds:[x,-25088,x+512,-24576]}},
    ...(options.model?{models:{[modality==="LIDAR"?"lidar":"visual"]:{sha256:options.model}}}:{})};
  await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,state,completed_at,queued_at)
    VALUES($1,$2,'SCAN',$3,$2,'MAINLAND',$4,CASE WHEN $4='COMPLETED' THEN clock_timestamp() END,
      clock_timestamp()-CASE WHEN $5 THEN interval '1 day' ELSE interval '0 days' END)`,
    [id,discoveryDigest(id),JSON.stringify(payload),options.complete===false?"RUNNING":"COMPLETED",options.older??false]);
  return {id,source,modality};
}
async function proposal(c:PoolClient,job:Scan,options:{id?:string;createdAt?:string;objectId?:string;engine?:string;kind?:string;x?:number;height?:number|null|string;omitHeight?:boolean;qualifiedLowCliff?:boolean}={}) {
  const id=options.id??randomUUID(),objectId=options.objectId??randomUUID(),kind=options.kind??"BOULDER",x=options.x??30800;
  if(!options.objectId) await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
    VALUES($1,$2,ST_Transform(ST_SetSRID(ST_MakePoint($3+1.5,-24998.5),3763),4326),
      ST_Transform(ST_MakeEnvelope($3,-25000,$3+3,-24997,3763),4326))`,[objectId,kind,x]);
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,
    location,footprint,score,payload,excluded,created_at)
    SELECT $1::uuid,id,$3,$1::uuid::text,$4,$5,$6,$7,$8,location,footprint,.7,$9,false,coalesce($10::timestamptz,clock_timestamp()) FROM rockdev.discovery_objects WHERE id=$2`,
    [id,objectId,job.id,kind,job.modality,options.engine??(job.modality==="LIDAR"?"GEOMETRY":"OWL_VIT"),job.source,sha,
      JSON.stringify({score:.7,base:options.qualifiedLowCliff?{}:null,sourceFace:null,reasonCodes:[],reviewFlags:[],
        metrics:{heightUncertaintyMetres:null,faceSlopeDegrees:options.qualifiedLowCliff?50:null,baseMeanSlopeDegrees:options.qualifiedLowCliff?5:null,
          baseP90SlopeDegrees:options.qualifiedLowCliff?7:null,baseMaxStepMetres:options.qualifiedLowCliff ? 0.2 : null,
          prominenceMetres:null,areaSquareMetres:9,...(options.omitHeight?{}:{heightMetres:options.height===undefined?3:options.height})},
        geology:{lithologies:[],contexts:[],behavior:[],composition:"UNSPECIFIED",coverage:"MISSING",conflictingObjectEvidence:false},
        geologicalGate:{decision:"NO_VETO",scoreContribution:0,reasonCodes:[],evidenceIds:[]},exclusionReasons:[]}),options.createdAt??null]);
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

describe.skipIf(!file)("completed discovery scan supersession (isolated PostGIS)",()=>{
  it.each(Array.from({length:10},(_,i)=>i))('selects deterministic same-revision evidence across UUID and insertion-order variation %i',async seed=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const firstId=discoveryUuid(`stable-evidence-${seed}-a`),secondId=discoveryUuid(`stable-evidence-${seed}-b`),ids=[firstId,secondId];
      if(seed%2)ids.reverse();
      const first=await proposal(c,await scan(c,`variation-${seed}-first`),{id:ids[0],createdAt:'2026-09-01T12:00:00Z',height:3});
      await proposal(c,await scan(c,`variation-${seed}-second`),{id:ids[1],objectId:first.objectId,createdAt:'2026-09-01T12:00:00Z',height:8});
      await c.query('SET LOCAL ROLE rockdev_api');
      const rows=(await c.query('SELECT id,object_id FROM rockdev.discovery_effective_candidate_read($1) ORDER BY id',[[first.objectId]])).rows;
      expect(rows).toEqual([{id:[...ids].sort().at(-1),object_id:first.objectId}]);
      expect((await c.query('SELECT id,object_id FROM rockdev.discovery_effective_candidates WHERE object_id=$1 ORDER BY id',[first.objectId])).rows).toEqual(rows);
    });
  });
  it('returns separate evidence for two scanner revisions and honors explicit revision selection',async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const a=await scan(c,'shared-revision-source',{revision:'fixture-revision-a'}),b=await scan(c,'shared-revision-source',{revision:'fixture-revision-b'});
      const first=await proposal(c,a,{height:3}),second=await proposal(c,b,{objectId:first.objectId,height:8});
      const bindings=(await c.query('SELECT job_id,revision_id FROM rockdev.discovery_scan_revision_bindings WHERE job_id=ANY($1::uuid[]) ORDER BY job_id',[[a.id,b.id]])).rows;
      expect(new Set(bindings.map(r=>r.revision_id)).size).toBe(2);
      const read=async()=>(await c.query('SELECT id FROM rockdev.discovery_effective_candidate_read($1) ORDER BY id',[[first.objectId]])).rows.map(r=>r.id);
      expect(await read()).toEqual([first.id,second.id].sort());
      for(const [job,id] of [[a,first.id],[b,second.id]] as const){
        await c.query("SELECT set_config('rockdev.scanner_revisions',$1,true)",[JSON.stringify([bindings.find(r=>r.job_id===job.id).revision_id])]);
        expect(await read()).toEqual([id]);
      }
      expect((await c.query('SELECT id FROM rockdev.discovery_candidates WHERE object_id=$1 ORDER BY id',[first.objectId])).rows.map(r=>r.id)).toEqual([first.id,second.id].sort());
    });
  });
  it('keeps national and bounded candidate policy identical while allowing narrow status projections',async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const job=await scan(c,randomUUID()),samples=[];
      for(const height of [1.99,2,5,10,10.01,null,'3'])samples.push(await proposal(c,job,{height}));
      samples.push(await proposal(c,job,{kind:'LOW_CLIFF',height:7,qualifiedLowCliff:true}));
      samples.push(await proposal(c,job,{kind:'LOW_CLIFF',height:7}));
      samples.push(await proposal(c,job,{kind:'CLIFF_TO_APRON',height:20}));
      samples.push(await proposal(c,job,{kind:'CLIFF_TO_APRON',height:20.01}));
      await observe(c,samples[2]!.objectId,'ABSENT');
      await observe(c,samples[3]!.objectId,'PRESENT','LOW_CLIFF');
      const obsolete=await proposal(c,await scan(c,job.source,{older:true}));
      await observe(c,obsolete.objectId,'PRESENT');
      const original=await readFile(new URL('../../../db/migrations/152_generate_rockfall_candidates_once.sql',import.meta.url),'utf8');
      const start=original.indexOf('CREATE OR REPLACE FUNCTION rockdev.discovery_candidate_base_read(');
      await c.query(original.slice(start,original.indexOf('$read$;',start)+7));
      const all=()=>c.query('SELECT * FROM rockdev.discovery_candidate_base_read(NULL) ORDER BY object_id');
      const ids=[samples[0]!.objectId,samples[3]!.objectId,samples.at(-1)!.objectId,obsolete.objectId];
      const bounded=()=>c.query('SELECT * FROM rockdev.discovery_candidate_base_read($1::uuid[]) ORDER BY object_id',[ids]);
      const nationalBefore=(await all()).rows,boundedBefore=(await bounded()).rows;
      expect(nationalBefore.some(row=>row.excluded)).toBe(true);
      expect(nationalBefore.some(row=>!row.excluded)).toBe(true);
      await c.query(await readFile(new URL('../../../db/migrations/270_discovery_candidate_projection.sql',import.meta.url),'utf8'));
      await c.query('SET LOCAL ROLE rockdev_api');
      expect((await all()).rows).toEqual(nationalBefore);
      expect((await bounded()).rows).toEqual(boundedBefore);
      const plan=(await c.query(`EXPLAIN(FORMAT JSON) SELECT count(*) FILTER(WHERE NOT excluded),
        count(*) FILTER(WHERE excluded) FROM rockdev.discovery_candidate_base_read(NULL)`)).rows[0]['QUERY PLAN'];
      expect(JSON.stringify(plan)).not.toContain('"Function Name":"discovery_candidate_base_read"');
    });
  },30000);
  it('preserves the complete read policy and pages through filtered and superseded identities without losing fused evidence',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const source=randomUUID(),job=await scan(c,source);
      await proposal(c,job,{id:'00000000-0000-4000-8000-000000000001',height:1.9});
      await proposal(c,job,{id:'00000000-0000-4000-8000-000000000002',height:10.1});
      for(const height of [2,5,null,'3'])await proposal(c,job,{height});
      const absent=await proposal(c,job);await observe(c,absent.objectId,'ABSENT');
      const fused=await proposal(c,job),visual=await scan(c,randomUUID(),{modality:'VISUAL'});
      await proposal(c,visual,{objectId:fused.objectId});
      const reviewed=await proposal(c,visual);await observe(c,reviewed.objectId,'PRESENT');
      await proposal(c,await scan(c,source,{older:true}));
      const currentMigration=await readFile(new URL('../../../db/migrations/105_discovery_completed_scan_context.sql',import.meta.url),'utf8');
      await c.query(currentMigration.slice(currentMigration.indexOf('CREATE OR REPLACE VIEW'),currentMigration.indexOf('-- Reassess current candidates')));
      const effectiveMigration=await readFile(new URL('../../../db/migrations/117_discovery_candidate_read_performance.sql',import.meta.url),'utf8');
      await c.query(effectiveMigration.slice(effectiveMigration.indexOf('CREATE OR REPLACE VIEW')));
      const before=(await c.query('SELECT * FROM rockdev.discovery_effective_candidates ORDER BY id')).rows;
      const optimized=await readFile(new URL('../../../db/migrations/122_discovery_map_read_efficiency.sql',import.meta.url),'utf8');
      await c.query(optimized.replace('CREATE FUNCTION rockdev.discovery_effective_candidate_read','CREATE OR REPLACE FUNCTION rockdev.discovery_effective_candidate_read'));
      await c.query('SET LOCAL ROLE rockdev_api');
      expect((await c.query('SELECT * FROM rockdev.discovery_effective_candidates ORDER BY id')).rows).toEqual(before);
      const service=new DiscoveryService(pool),q={west:-10,south:37,east:-6,north:42,limit:2},seen:string[]=[];
      let cursor:string|undefined;
      for(let i=0;i<20;i++) {
        const page=await service.map({...q,...(cursor?{cursor}:{})});
        if(i===0){expect(page.candidates).toEqual([]);expect(page.nextCursor).not.toBeNull();}
        seen.push(...page.candidates.map(c=>c.candidateId));
        if(!page.nextCursor)break;
        expect(page.nextCursor).not.toBe(cursor);cursor=page.nextCursor;
      }
      expect(seen).toEqual(before.filter(c=>!c.excluded&&c.modality==='LIDAR').map(c=>c.id));
      expect(new Set(seen).size).toBe(seen.length);
      expect((await service.candidate(fused.id))?.modalities.sort()).toEqual(['LIDAR','VISUAL']);
    });
  },30000);
  it("preserves current candidate policy when sharing evidence and indexing nullable context lookups",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const job=await scan(c,randomUUID());
      for(const height of [1.9,2,5,10.1,null,'3'])await proposal(c,job,{height});
      const absent=await proposal(c,job);await observe(c,absent.objectId,'ABSENT');
      const visual=await scan(c,randomUUID(),{modality:'VISUAL'});
      const reviewed=await proposal(c,visual);await observe(c,reviewed.objectId,'PRESENT');
      await proposal(c,visual);await proposal(c,visual,{objectId:absent.objectId});
      const query=()=>c.query('SELECT id,object_id,kind,score,modalities,presence,excluded,exclusion_reasons,geological_gate FROM rockdev.discovery_effective_candidates ORDER BY id');
      await c.query(await readFile(new URL('../../../db/migrations/115_discovery_prescan_geology.sql',import.meta.url),'utf8'));
      const before=(await query()).rows;
      const migration=await readFile(new URL('../../../db/migrations/117_discovery_candidate_read_performance.sql',import.meta.url),'utf8');
      await c.query(migration.slice(migration.indexOf('CREATE OR REPLACE VIEW')));
      await c.query('SET LOCAL ROLE rockdev_api');
      expect((await query()).rows).toEqual(before);
      expect(before.some(v=>v.excluded)).toBe(true);expect(before.some(v=>!v.excluded)).toBe(true);
    });
  },30000);
  it("retires vanished unreviewed proposals only after a replacement completes, keeping other LiDAR cells and historical imagery evidence",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const source=randomUUID(),old=await scan(c,source),a=await proposal(c,old),b=await proposal(c,old,{x:30805});
      const otherCell=await proposal(c,await scan(c,source,{cell:31232}),{x:31300});
      const visual=await proposal(c,await scan(c,source,{modality:"VISUAL"}),{x:30810});
      const replacement=await scan(c,source,{complete:false}),partial=await proposal(c,replacement,{x:30820});
      expect(await current(c,source)).toEqual([a.id,b.id,otherCell.id].sort());
      await c.query("UPDATE rockdev.discovery_jobs SET state='CANCELLED' WHERE id=$1",[replacement.id]);
      expect(await current(c,source)).not.toContain(partial.id);
      await scan(c,source); // A completed, empty replacement is a real result.
      expect(await current(c,source)).toEqual([otherCell.id].sort());
      expect((await c.query("SELECT id FROM rockdev.discovery_candidates WHERE id=ANY($1::uuid[])",[[a.id,b.id,partial.id]])).rowCount).toBe(3);
      expect((await c.query("SELECT id FROM rockdev.discovery_observations WHERE object_id=ANY($1::uuid[])",[[a.objectId,b.objectId]])).rowCount).toBe(0);
      // A delayed older request cannot restore obsolete output after a newer scan.
      const delayed=await proposal(c,await scan(c,source,{older:true}),{x:30830});
      expect(await current(c,source)).not.toContain(delayed.id);
      await c.query("SET LOCAL ROLE rockdev_api");
      expect(await current(c,source)).toEqual([otherCell.id].sort());
    });
  },30_000);

  it("requires apron source height strictly above 5 m immediately without losing old measurements or human review",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      await c.query(await readFile(new URL("../../../db/migrations/109_discovery_candidate_height_range.sql",import.meta.url),"utf8"));
      const source=randomUUID(),job=await scan(c,source),samples=[];
      for(const [height,reason] of [[4.051,"APRON_SOURCE_HEIGHT_NOT_ABOVE_SHORT_CLIFF_MAXIMUM"],
        [5,"APRON_SOURCE_HEIGHT_NOT_ABOVE_SHORT_CLIFF_MAXIMUM"],[5.01,null],[22.8,null],[80,null],
        [null,"APRON_SOURCE_HEIGHT_UNVERIFIED"],["5.01","APRON_SOURCE_HEIGHT_UNVERIFIED"]] as const) {
        const candidate=await proposal(c,job,{kind:"CLIFF_TO_APRON",height,x:30800+samples.length*5});
        samples.push({...candidate,height,reason});
      }
      const legacy=await proposal(c,job,{kind:"CLIFF_TO_APRON",omitHeight:true,x:30840});
      const observation=await observe(c,samples[1]!.objectId,"PRESENT","CLIFF_TO_APRON");
      await observe(c,samples[5]!.objectId,"PRESENT","CLIFF_TO_APRON");
      const original=(await c.query("SELECT id,payload FROM rockdev.discovery_candidates WHERE job_id=$1 ORDER BY id",[job.id])).rows;
      expect((await c.query("SELECT id FROM rockdev.discovery_effective_candidates WHERE source_id=$1 AND NOT excluded",[source])).rowCount).toBe(8);
      await c.query(await readFile(new URL("../../../db/migrations/110_discovery_apron_source_height.sql",import.meta.url),"utf8"));
      await c.query("SET LOCAL ROLE rockdev_api");
      const effective=(await c.query("SELECT id,excluded,exclusion_reasons,presence,geological_gate FROM rockdev.discovery_effective_candidates WHERE source_id=$1",[source])).rows;
      for(const sample of samples)expect(effective.find(row=>row.id===sample.id)).toMatchObject({
        excluded:sample.reason!==null,exclusion_reasons:sample.reason?[sample.reason]:[],geological_gate:{decision:"NO_VETO"},
      });
      expect(effective.find(row=>row.id===legacy.id)).toMatchObject({excluded:true,exclusion_reasons:["APRON_SOURCE_HEIGHT_UNVERIFIED"]});
      expect(effective.find(row=>row.id===samples[1]!.id)).toMatchObject({presence:"PRESENT",excluded:true});
      expect((await c.query("SELECT id,payload FROM rockdev.discovery_candidates WHERE job_id=$1 ORDER BY id",[job.id])).rows).toEqual(original);
      expect((await c.query("SELECT presence FROM rockdev.discovery_observations WHERE id=$1",[observation])).rows).toEqual([{presence:"PRESENT"}]);
      await c.query("RESET ROLE");
      await scan(c,source);
      expect((await c.query("SELECT id,excluded,exclusion_reasons FROM rockdev.discovery_effective_candidates WHERE source_id=$1 ORDER BY id",[source])).rows)
        .toEqual([samples[1]!,samples[5]!].map(sample=>({id:sample.id,excluded:true,exclusion_reasons:[sample.reason]})).sort((a,b)=>a.id.localeCompare(b.id)));
    });
  },30_000);

  it("retains human presence and absence after an empty rescan without making historical inference current again",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const source=randomUUID(),old=await scan(c,source);
      const present=await proposal(c,old),absent=await proposal(c,old,{x:30805}),uncertain=await proposal(c,old,{x:30810});
      const observationIds=[await observe(c,present.objectId,"PRESENT"),await observe(c,absent.objectId,"ABSENT"),await observe(c,uncertain.objectId,"UNCERTAIN")];
      await scan(c,source);
      expect(await current(c,source)).toEqual([present.id,absent.id,uncertain.id].sort());
      const effective=(await c.query("SELECT object_id,presence,excluded FROM rockdev.discovery_effective_candidates WHERE source_id=$1",[source])).rows;
      expect(effective.find(r=>r.object_id===present.objectId)).toMatchObject({presence:"PRESENT",excluded:false});
      expect(effective.find(r=>r.object_id===absent.objectId)).toMatchObject({presence:"ABSENT",excluded:true});
      expect(effective.find(r=>r.object_id===uncertain.objectId)).toMatchObject({presence:"UNCERTAIN",excluded:false});
      const replacement=await proposal(c,await scan(c,source),{objectId:present.objectId});
      expect(await current(c,source)).toEqual([replacement.id,absent.id,uncertain.id].sort());
      expect((await c.query("SELECT id FROM rockdev.discovery_observations WHERE id=ANY($1::uuid[])",[observationIds])).rowCount).toBe(3);
    });
  },30_000);

  it("keeps retired image evidence out of active reads while retaining paired LiDAR and human history",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const visual=await scan(c,randomUUID(),{modality:"VISUAL"}),alone=await proposal(c,visual);
      const paired=await proposal(c,visual,{x:30805}),geometry=await proposal(c,await scan(c,randomUUID()),{objectId:paired.objectId});
      const human=await proposal(c,visual,{x:30810});await observe(c,human.objectId,"PRESENT");
      const effective=async(objectId:string)=>(await c.query("SELECT excluded,modalities,presence FROM rockdev.discovery_effective_candidates WHERE object_id=$1",[objectId])).rows[0];
      expect(await effective(alone.objectId)).toBeUndefined();expect(await effective(human.objectId)).toBeUndefined();
      expect(await effective(paired.objectId)).toMatchObject({excluded:false,modalities:['LIDAR']});
      expect((await c.query('SELECT id FROM rockdev.discovery_current_evidence_read($1)',[[alone.objectId,paired.objectId,human.objectId]])).rows.map(r=>r.id)).toEqual([geometry.id]);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_candidates WHERE job_id=$1',[visual.id])).rows[0]!.n).toBe(3);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.discovery_observations WHERE object_id=$1',[human.objectId])).rows[0]!.n).toBe(1);
    });
  },30_000);

  it("applies the inclusive boulder height range immediately to existing results without rewriting observations or raw measurements",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      await c.query(await readFile(new URL("../../../db/migrations/108_discovery_bootstrap_visual_review.sql",import.meta.url),"utf8"));
      const source=randomUUID(),job=await scan(c,source);
      const samples=[];
      for(const [height,reason] of [[1.99,"BOULDER_HEIGHT_BELOW_MINIMUM"],[2,null],[5,null],[5.01,"BOULDER_HEIGHT_ABOVE_MAXIMUM"],
        [8.633,"BOULDER_HEIGHT_ABOVE_MAXIMUM"],[null,"BOULDER_HEIGHT_UNVERIFIED"],["3","BOULDER_HEIGHT_UNVERIFIED"]] as const) {
        const candidate=await proposal(c,job,{height,x:30800+samples.length*5});
        samples.push({...candidate,height,reason});
      }
      const legacy=await proposal(c,job,{omitHeight:true,x:30840});
      const observation=await observe(c,samples[4]!.objectId,"PRESENT");
      const original=(await c.query("SELECT id,payload FROM rockdev.discovery_candidates WHERE job_id=$1 ORDER BY id",[job.id])).rows;
      expect((await c.query("SELECT id FROM rockdev.discovery_effective_candidates WHERE source_id=$1 AND NOT excluded",[source])).rowCount).toBe(8);
      await c.query(await readFile(new URL("../../../db/migrations/109_discovery_candidate_height_range.sql",import.meta.url),"utf8"));
      await c.query("SET LOCAL ROLE rockdev_api");
      const effective=(await c.query("SELECT id,excluded,exclusion_reasons,presence,geological_gate FROM rockdev.discovery_effective_candidates WHERE source_id=$1",[source])).rows;
      for(const sample of samples)expect(effective.find(row=>row.id===sample.id)).toMatchObject({
        excluded:sample.reason!==null,exclusion_reasons:sample.reason?[sample.reason]:[],geological_gate:{decision:"NO_VETO"},
      });
      expect(effective.find(row=>row.id===legacy.id)).toMatchObject({excluded:true,exclusion_reasons:["BOULDER_HEIGHT_UNVERIFIED"]});
      expect(effective.find(row=>row.id===samples[4]!.id)).toMatchObject({presence:"PRESENT",excluded:true});
      expect((await c.query("SELECT id,payload FROM rockdev.discovery_candidates WHERE job_id=$1 ORDER BY id",[job.id])).rows).toEqual(original);
      expect((await c.query("SELECT presence FROM rockdev.discovery_observations WHERE id=$1",[observation])).rows).toEqual([{presence:"PRESENT"}]);
    });
  },30_000);

  it("applies the current 10 m direct limits and the strictly-over-20 m rockfall source limit",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const job=await scan(c,randomUUID());
      const boulder10=await proposal(c,job,{height:10,x:30800});
      const boulderOver=await proposal(c,job,{height:10.01,x:30900});
      const low10=await proposal(c,job,{kind:"LOW_CLIFF",height:10,x:31000,qualifiedLowCliff:true});
      const lowOver=await proposal(c,job,{kind:"LOW_CLIFF",height:10.01,x:31100,qualifiedLowCliff:true});
      const apron20=await proposal(c,job,{kind:"CLIFF_TO_APRON",height:20,x:31200});
      const apronOver=await proposal(c,job,{kind:"CLIFF_TO_APRON",height:20.01,x:31300});
      const read=async(objectId:string)=>(await c.query("SELECT excluded,exclusion_reasons FROM rockdev.discovery_effective_candidates WHERE object_id=$1",[objectId])).rows[0];
      expect(await read(boulder10.objectId)).toMatchObject({excluded:false,exclusion_reasons:[]});
      expect(await read(boulderOver.objectId)).toMatchObject({excluded:true,exclusion_reasons:["BOULDER_HEIGHT_ABOVE_MAXIMUM"]});
      expect(await read(low10.objectId)).toMatchObject({excluded:false,exclusion_reasons:[]});
      expect(await read(lowOver.objectId)).toMatchObject({excluded:true});
      expect(await read(apron20.objectId)).toMatchObject({excluded:true,exclusion_reasons:["APRON_SOURCE_HEIGHT_NOT_ABOVE_ROCKFALL_MINIMUM"]});
      expect(await read(apronOver.objectId)).toMatchObject({excluded:false,exclusion_reasons:[]});
    });
  },30_000);

  it("keeps historical human-linked oversize and unknown objects review-only after an empty replacement scan",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const source=randomUUID(),job=await scan(c,source);
      const oversized=await proposal(c,job,{height:12.633}),unknown=await proposal(c,job,{height:null,x:30805});
      await observe(c,oversized.objectId,"PRESENT");await observe(c,unknown.objectId,"PRESENT");
      await scan(c,source);
      expect(await current(c,source)).toEqual([oversized.id,unknown.id].sort());
      const effective=(await c.query("SELECT id,excluded,exclusion_reasons,presence FROM rockdev.discovery_effective_candidates WHERE source_id=$1",[source])).rows;
      expect(effective.find(row=>row.id===oversized.id)).toMatchObject({excluded:true,presence:"PRESENT",exclusion_reasons:["BOULDER_HEIGHT_ABOVE_MAXIMUM"]});
      expect(effective.find(row=>row.id===unknown.id)).toMatchObject({excluded:true,presence:"PRESENT",exclusion_reasons:["BOULDER_HEIGHT_UNVERIFIED"]});
    });
  },30_000);

  it("checks the final selected LiDAR height across learned and fused evidence without converting a cliff measurement to boulder height",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const effective=async(objectId:string)=>(await c.query("SELECT excluded,exclusion_reasons,engine,presence FROM rockdev.discovery_effective_candidates WHERE object_id=$1",[objectId])).rows[0];
      const bootstrap=await proposal(c,await scan(c,randomUUID(),{modality:"VISUAL"}),{height:null});
      await observe(c,bootstrap.objectId,"PRESENT");
      expect(await effective(bootstrap.objectId)).toBeUndefined();
      for(const modality of ["LIDAR"] as const) {
        const model=discoveryDigest(randomUUID()),snapshot=randomUUID(),receipt=randomUUID();
        const job=await scan(c,randomUUID(),{modality,model});
        await c.query("INSERT INTO rockdev.discovery_training_snapshots(id,modality,snapshot_sha256,snapshot) VALUES($1,$2,$3,'{}')",[snapshot,modality,discoveryDigest(snapshot)]);
        await c.query("INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,'{}',false)",[receipt,job.id,discoveryDigest(receipt)]);
        await c.query("INSERT INTO rockdev.discovery_models(model_sha256,snapshot_id,modality,artifact,receipt_id) VALUES($1,$2,$3,'{}',$4)",[model,snapshot,modality,receipt]);
        await c.query("INSERT INTO rockdev.discovery_model_activations(id,modality,model_sha256,reason) VALUES($1,$2,$3,'Isolated height policy model fixture')",[randomUUID(),modality,model]);
        const engine="TERRAIN_FCN";
        const known=await proposal(c,job,{engine,height:10}),unknown=await proposal(c,job,{engine,height:null}),large=await proposal(c,job,{engine,height:10.01});
        expect(await effective(known.objectId)).toMatchObject({excluded:false,exclusion_reasons:[]});
        expect(await effective(unknown.objectId)).toMatchObject({excluded:true,exclusion_reasons:["BOULDER_HEIGHT_UNVERIFIED"]});
        expect(await effective(large.objectId)).toMatchObject({excluded:true,exclusion_reasons:["BOULDER_HEIGHT_ABOVE_MAXIMUM"]});
        const geometry=await proposal(c,await scan(c,randomUUID()),{objectId:known.objectId,height:8.633});
        expect(await effective(geometry.objectId)).toMatchObject({engine:"GEOMETRY",excluded:false,exclusion_reasons:[]});
      }
      const apron=await proposal(c,await scan(c,randomUUID()),{kind:"CLIFF_TO_APRON",height:20.01,x:31000});
      expect(await effective(apron.objectId)).toMatchObject({excluded:false,exclusion_reasons:[]});
      await observe(c,apron.objectId,"PRESENT");
      expect(await effective(apron.objectId)).toMatchObject({excluded:true,presence:"PRESENT",exclusion_reasons:["BOULDER_HEIGHT_UNVERIFIED"]});
      const reclassifiedBoulder=await proposal(c,await scan(c,randomUUID()),{height:8,x:31200});
      await observe(c,reclassifiedBoulder.objectId,"PRESENT","CLIFF_TO_APRON");
      expect(await effective(reclassifiedBoulder.objectId)).toMatchObject({excluded:true,presence:"PRESENT",exclusion_reasons:["APRON_SOURCE_HEIGHT_UNVERIFIED"]});
    });
  },30_000);
});

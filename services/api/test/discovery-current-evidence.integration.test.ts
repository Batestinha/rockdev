import {randomUUID} from "node:crypto";
import type {PoolClient} from "pg";
import {describe,expect,it} from "vitest";
import {discoveryDatabaseFixture} from "./discovery-database-fixture.js";
import {discoveryDigest} from "../src/rockdev/discovery-support.js";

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
async function proposal(c:PoolClient,job:Scan,options:{objectId?:string;engine?:string;kind?:string;x?:number}={}) {
  const id=randomUUID(),objectId=options.objectId??randomUUID(),kind=options.kind??"BOULDER",x=options.x??30800;
  if(!options.objectId) await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint)
    VALUES($1,$2,ST_Transform(ST_SetSRID(ST_MakePoint($3+1.5,-24998.5),3763),4326),
      ST_Transform(ST_MakeEnvelope($3,-25000,$3+3,-24997,3763),4326))`,[objectId,kind,x]);
  await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,
    location,footprint,score,payload,excluded)
    SELECT $1::uuid,id,$3,$1::uuid::text,$4,$5,$6,$7,$8,location,footprint,.7,$9,false FROM rockdev.discovery_objects WHERE id=$2`,
    [id,objectId,job.id,kind,job.modality,options.engine??(job.modality==="LIDAR"?"GEOMETRY":"OWL_VIT"),job.source,sha,
      JSON.stringify({score:.7,geology:{},geologicalGate:{decision:"NO_VETO",scoreContribution:0},exclusionReasons:[]})]);
  return {id,objectId};
}
async function observe(c:PoolClient,objectId:string,presence:"PRESENT"|"ABSENT"|"UNCERTAIN") {
  const id=randomUUID();
  await c.query(`INSERT INTO rockdev.discovery_observations(id,object_id,revision,actor_user_id,request_sha256,observation,presence,method,observed_at)
    VALUES($1,$2,1,$3,$4,$5,$6,'TERRAIN',clock_timestamp())`,[id,objectId,randomUUID(),discoveryDigest(id),JSON.stringify({kind:"BOULDER",presence}),presence]);
  return id;
}
async function current(c:PoolClient,source:string) {
  return (await c.query<{id:string}>("SELECT id FROM rockdev.discovery_current_evidence WHERE source_id=$1 ORDER BY id",[source])).rows.map(r=>r.id).sort();
}

describe.skipIf(!file)("completed discovery scan supersession (isolated PostGIS)",()=>{
  it("retires vanished unreviewed proposals only after a replacement completes, keeping other cells and modalities",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const source=randomUUID(),old=await scan(c,source),a=await proposal(c,old),b=await proposal(c,old,{x:30805});
      const otherCell=await proposal(c,await scan(c,source,{cell:31232}),{x:31300});
      const visual=await proposal(c,await scan(c,source,{modality:"VISUAL"}),{x:30810});
      const replacement=await scan(c,source,{complete:false}),partial=await proposal(c,replacement,{x:30820});
      expect(await current(c,source)).toEqual([a.id,b.id,otherCell.id,visual.id].sort());
      await c.query("UPDATE rockdev.discovery_jobs SET state='CANCELLED' WHERE id=$1",[replacement.id]);
      expect(await current(c,source)).not.toContain(partial.id);
      await scan(c,source); // A completed, empty replacement is a real result.
      expect(await current(c,source)).toEqual([otherCell.id,visual.id].sort());
      expect((await c.query("SELECT id FROM rockdev.discovery_candidates WHERE id=ANY($1::uuid[])",[[a.id,b.id,partial.id]])).rowCount).toBe(3);
      expect((await c.query("SELECT id FROM rockdev.discovery_observations WHERE object_id=ANY($1::uuid[])",[[a.objectId,b.objectId]])).rowCount).toBe(0);
      // A delayed older request cannot restore obsolete output after a newer scan.
      const delayed=await proposal(c,await scan(c,source,{older:true}),{x:30830});
      expect(await current(c,source)).not.toContain(delayed.id);
      await c.query("SET LOCAL ROLE rockdev_api");
      expect(await current(c,source)).toEqual([otherCell.id,visual.id].sort());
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

  it("holds unqualified visual leads for review but keeps geometry, accepted human presence and current trained visual predictions",async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      await c.query("INSERT INTO rockdev.discovery_model_activations(id,modality,reason) VALUES($1,'VISUAL','Isolated bootstrap test')",[randomUUID()]);
      const alone=await proposal(c,await scan(c,randomUUID(),{modality:"VISUAL"}));
      const paired=await proposal(c,await scan(c,randomUUID(),{modality:"VISUAL"}),{x:30805});
      const geometric=await proposal(c,await scan(c,randomUUID()),{objectId:paired.objectId});
      const human=await proposal(c,await scan(c,randomUUID(),{modality:"VISUAL"}),{x:30810});
      await observe(c,human.objectId,"PRESENT");
      const effective=async(objectId:string)=>(await c.query("SELECT excluded,exclusion_reasons,geological_gate,presence FROM rockdev.discovery_effective_candidates WHERE object_id=$1",[objectId])).rows[0];
      expect(await effective(alone.objectId)).toMatchObject({excluded:true,exclusion_reasons:["BOOTSTRAP_VISUAL_REVIEW_REQUIRED"],geological_gate:{decision:"NO_VETO"},presence:null});
      expect(await effective(paired.objectId)).toMatchObject({excluded:false,exclusion_reasons:[]});
      expect(await effective(human.objectId)).toMatchObject({excluded:false,exclusion_reasons:[],presence:"PRESENT"});
      expect((await c.query("SELECT id FROM rockdev.discovery_current_evidence WHERE id=ANY($1::uuid[])",[[alone.id,paired.id,geometric.id,human.id]])).rowCount).toBe(4);

      // Immutable model/activation fixtures exercise the real current-model SQL;
      // training qualification itself is covered by the model promotion tests.
      const model="e".repeat(64),snapshot=randomUUID(),receipt=randomUUID();
      const trainedJob=await scan(c,randomUUID(),{modality:"VISUAL",model});
      await c.query("INSERT INTO rockdev.discovery_training_snapshots(id,modality,snapshot_sha256,snapshot) VALUES($1,'VISUAL',$2,'{}')",[snapshot,discoveryDigest(snapshot)]);
      await c.query("INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,'{}',false)",[receipt,trainedJob.id,discoveryDigest(receipt)]);
      await c.query("INSERT INTO rockdev.discovery_models(model_sha256,snapshot_id,modality,artifact,receipt_id) VALUES($1,$2,'VISUAL','{}',$3)",[model,snapshot,receipt]);
      await c.query("INSERT INTO rockdev.discovery_model_activations(id,modality,model_sha256,reason) VALUES($1,'VISUAL',$2,'Isolated qualified model selection fixture')",[randomUUID(),model]);
      const trained=await proposal(c,trainedJob,{engine:"VISUAL_DETECTOR",x:30820});
      expect(await effective(trained.objectId)).toMatchObject({excluded:false,exclusion_reasons:[]});
      expect(await effective(human.objectId)).toMatchObject({excluded:false,presence:"PRESENT"});
      const stale=await proposal(c,await scan(c,randomUUID(),{modality:"VISUAL",model:"f".repeat(64)}),{engine:"VISUAL_DETECTOR",x:30825});
      expect(await effective(stale.objectId)).toBeUndefined();
      expect((await c.query("SELECT id FROM rockdev.discovery_candidates WHERE id=$1",[alone.id])).rowCount).toBe(1);
    });
  },30_000);
});

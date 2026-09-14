import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  NationalDetectorWorkSchema, NationalManualWorkSchema, NationalManualReceiptSchema,
  NationalTrainingSnapshotSchema, NationalTrainingWorkSchema, NationalTrainingItemSchema,
  NationalModelReceiptSchema, rockdevDetectorScores,
  type NationalTrainingSnapshot, type NationalDetectorProfile, type NationalDetectorSource,
  type NationalModelReceipt, type RockdevCompactCnnModel,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import { NationalDetectorError, nationalDigest, nationalUuid, nationalHalo, nationalUnsuppressed } from "./national-detector-service.js";

function fail(code:string,message:string):never {throw new NationalDetectorError(code,message);}
const eligibleManual = `c.place_epoch=2 AND c.creation_origin IN ('DIRECT','MERGIN')
  AND c.location IS NOT NULL AND c.archived_at IS NULL AND c.tombstoned_at IS NULL
  AND c.standalone_lifecycle NOT IN ('BUSTED','ARCHIVED')
  AND NOT EXISTS(SELECT 1 FROM rockdev.national_candidate_places origin WHERE origin.boulder_id=c.id)
  AND NOT EXISTS (WITH RECURSIVE ancestors AS (
    SELECT p.id,p.parent_id,p.lifecycle,p.tombstoned_at FROM rockdev.development_place_containers p WHERE p.id=c.parent_place_id
    UNION ALL SELECT p.id,p.parent_id,p.lifecycle,p.tombstoned_at FROM rockdev.development_place_containers p JOIN ancestors a ON p.id=a.parent_id)
    SELECT 1 FROM ancestors WHERE lifecycle IN ('BUSTED','ARCHIVED') OR tombstoned_at IS NOT NULL)
  AND ${nationalUnsuppressed}
  AND NOT EXISTS(SELECT 1 FROM rockdev.national_detector_candidates proposal
    WHERE ST_DWithin(proposal.location::geography,c.location::geography,12))`;
const manualFrom = `FROM rockdev.boulders c JOIN rockdev.national_detector_profiles p ON ST_Covers(p.geography,c.location)
  JOIN rockdev.national_source_releases s ON s.manifest_sha256=p.source_manifest_sha256
  JOIN rockdev.national_processing_control control ON control.territory=s.manifest->>'territory'`;
export function nationalPartition(block:string):"TRAIN"|"HOLDOUT" {
  return Number.parseInt(nationalDigest(block).slice(0,8),16)%3===0?"HOLDOUT":"TRAIN";
}
export function nationalTrainingReady(items:NationalTrainingSnapshot["items"]):boolean {
  const positive=items.filter(i=>i.truth).length, negative=items.length-positive;
  return items.length>=300 && positive>=60 && negative>=60 && ["TRAIN","HOLDOUT"].every(partition=>
    items.some(i=>i.partition===partition&&i.truth)&&items.some(i=>i.partition===partition&&!i.truth));
}
export function nationalModelMetrics(model:RockdevCompactCnnModel,items:NationalTrainingSnapshot["items"]) {
  let truePositive=0,falsePositive=0,trueNegative=0,falseNegative=0;
  for(const item of items.filter(i=>i.partition==="HOLDOUT")) {
    const score=rockdevDetectorScores(model,item.channels);
    const positive=score.heuristicScore>=.35&&score.modelScore>=.5&&score.ensembleScore>=.55;
    if(positive) {if(item.truth)truePositive++;else falsePositive++;}
    else if(item.truth)falseNegative++;else trueNegative++;
  }
  const predictedPositives=truePositive+falsePositive;
  return {truePositive,falsePositive,trueNegative,falseNegative,predictedPositives,precision:predictedPositives?truePositive/predictedPositives:0};
}
export class NationalTrainingService {
  constructor(private readonly pool:DatabasePool) {}
  private async tx<T>(fn:(c:PoolClient)=>Promise<T>) {
    const c=await this.pool.connect();try{await c.query("BEGIN");const result=await fn(c);await c.query("COMMIT");return result;}
    catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
  }
  async pending() {
    return (await this.pool.query<{pending:boolean}>(`SELECT EXISTS(
      SELECT 1 ${manualFrom} WHERE NOT control.paused AND ${eligibleManual}
        AND NOT EXISTS(SELECT 1 FROM rockdev.national_manual_feature_jobs j WHERE j.boulder_id=c.id AND j.geometry_revision=c.geometry_revision
          AND j.profile_id=p.id AND (j.completed_at IS NOT NULL OR j.lease_until>clock_timestamp() OR j.retry_after>clock_timestamp()))
      ) OR EXISTS(SELECT 1 FROM rockdev.national_training_work w
        JOIN rockdev.national_detector_training_snapshots t ON t.id=w.snapshot_id
        JOIN rockdev.national_source_releases s ON s.manifest_sha256=t.source_manifest_sha256
        JOIN rockdev.national_processing_control control ON control.territory=s.manifest->>'territory'
        WHERE NOT control.paused AND w.completed_at IS NULL AND w.retry_after<=clock_timestamp()
        AND (w.lease_until IS NULL OR w.lease_until<clock_timestamp())) pending`)).rows[0]!.pending;
  }
  async manualClaim() {
    return this.tx(async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('national-manual-claim',0))");
      const row=(await c.query<{boulder_id:string;geometry_revision:string;location:object;profile:NationalDetectorProfile;
        profile_sha256:string;manifest:NationalDetectorSource;cell_x:number;cell_y:number}>(`SELECT c.id boulder_id,c.geometry_revision,
          ST_AsGeoJSON(c.location)::jsonb location,p.profile,p.profile_sha256,s.manifest,
          floor(ST_X(ST_Transform(c.location,substring(s.manifest->>'nativeCrs' from 6)::int))/2000)::int cell_x,
          floor(ST_Y(ST_Transform(c.location,substring(s.manifest->>'nativeCrs' from 6)::int))/2000)::int cell_y
        ${manualFrom} WHERE NOT control.paused AND ${eligibleManual}
        AND NOT EXISTS(SELECT 1 FROM rockdev.national_manual_feature_jobs j WHERE j.boulder_id=c.id AND j.geometry_revision=c.geometry_revision
          AND j.profile_id=p.id AND (j.completed_at IS NOT NULL OR j.lease_until>clock_timestamp() OR j.retry_after>clock_timestamp()))
        ORDER BY c.created_at,c.id,p.created_at DESC,p.id LIMIT 1`)).rows[0];
      if(!row)return;
      const key=nationalDigest({boulderId:row.boulder_id,geometryRevision:Number(row.geometry_revision),profileSha256:row.profile_sha256});
      const id=nationalUuid(`manual:${key}`),lease=randomUUID();
      await c.query(`INSERT INTO rockdev.national_manual_feature_jobs(id,job_key,boulder_id,geometry_revision,profile_id,location,crs,cell_x,cell_y)
        VALUES($1,$2,$3,$4,$5,ST_GeomFromGeoJSON($6),$7,$8,$9) ON CONFLICT DO NOTHING`,
        [id,key,row.boulder_id,row.geometry_revision,row.profile.profileId,JSON.stringify(row.location),Number(row.manifest.nativeCrs.slice(5)),row.cell_x,row.cell_y]);
      await c.query(`UPDATE rockdev.national_manual_feature_jobs SET lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes',attempts=attempts+1 WHERE id=$1`,[id,lease]);
      return this.manualWork(c,id,lease);
    });
  }
  private async manualWork(c:PoolClient,id:string,lease:string) {
    const r=(await c.query<{job_key:string;boulder_id:string;geometry_revision:string;location:object;profile:NationalDetectorProfile;
      manifest:NationalDetectorSource;cell_x:number;cell_y:number}>(`SELECT j.*,ST_AsGeoJSON(j.location)::jsonb location,p.profile,s.manifest
      FROM rockdev.national_manual_feature_jobs j JOIN rockdev.national_detector_profiles p ON p.id=j.profile_id
      JOIN rockdev.national_source_releases s ON s.manifest_sha256=p.source_manifest_sha256 WHERE j.id=$1`,[id])).rows[0]!;
    return NationalManualWorkSchema.parse({boulderId:r.boulder_id,geometryRevision:Number(r.geometry_revision),location:r.location,
      work:NationalDetectorWorkSchema.parse({schemaVersion:1,contract:"topomare.rockdev.national-detector-work.v1",
        jobId:id,jobKey:r.job_key,leaseId:lease,stage:"ACQUIRE",source:r.manifest,profile:r.profile,
        cell:{crs:r.manifest.nativeCrs,x:r.cell_x,y:r.cell_y,sizeMetres:2000,haloMetres:nationalHalo(r.profile),
          bounds:[r.cell_x*2000,r.cell_y*2000,(r.cell_x+1)*2000,(r.cell_y+1)*2000]}})});
  }
  async heartbeat(kind:"manual"|"training",id:string,lease:string) {
    const table=kind==="manual"?"national_manual_feature_jobs":"national_training_work";
    const key=kind==="manual"?"id":"snapshot_id";
    const source=kind==="manual"?`SELECT p.source_manifest_sha256 FROM rockdev.national_detector_profiles p WHERE p.id=w.profile_id`:
      `SELECT t.source_manifest_sha256 FROM rockdev.national_detector_training_snapshots t WHERE t.id=w.snapshot_id`;
    return (await this.pool.query(`UPDATE rockdev.${table} w SET lease_until=clock_timestamp()+interval '5 minutes'
      WHERE w.${key}=$1 AND w.lease_id=$2 AND w.lease_until>clock_timestamp() AND w.completed_at IS NULL
      AND EXISTS(SELECT 1 FROM rockdev.national_source_releases s JOIN rockdev.national_processing_control control
        ON control.territory=s.manifest->>'territory' WHERE NOT control.paused AND s.manifest_sha256=(${source}))`,[id,lease])).rowCount===1;
  }
  async failed(kind:"manual"|"training",id:string,lease:string) {
    const table=kind==="manual"?"national_manual_feature_jobs":"national_training_work",key=kind==="manual"?"id":"snapshot_id";
    await this.pool.query(`UPDATE rockdev.${table} SET lease_id=NULL,lease_until=NULL,
      retry_after=clock_timestamp()+least(3600,60*greatest(1,attempts))*interval '1 second'
      WHERE ${key}=$1 AND lease_id=$2 AND completed_at IS NULL`,[id,lease]);
  }
  async manualPublish(input:unknown) {
    const receipt=NationalManualReceiptSchema.parse(input),sha=nationalDigest(receipt);
    return this.tx(async c=>{
      const prior=(await c.query<{receipt_sha256:string}>("SELECT receipt_sha256 FROM rockdev.national_manual_features WHERE job_id=$1",[receipt.jobId])).rows[0];
      if(prior){if(prior.receipt_sha256!==sha)fail("manual_receipt_conflict","manual work has different retained evidence");return {replayed:true};}
      const job=(await c.query<{lease_id:string;valid:boolean}>(`SELECT lease_id,lease_until>clock_timestamp() valid FROM rockdev.national_manual_feature_jobs WHERE id=$1 FOR UPDATE`,[receipt.jobId])).rows[0];
      if(!job?.valid||job.lease_id!==receipt.leaseId)fail("lease_conflict","manual evidence needs the current lease");
      if(nationalDigest(await this.manualWork(c,receipt.jobId,receipt.leaseId))!==receipt.workSha256)fail("manual_binding","manual evidence differs from its immutable source and point");
      await c.query(`INSERT INTO rockdev.national_manual_features(job_id,receipt_sha256,receipt,channels,feature_sha256) VALUES($1,$2,$3,$4,$5)`,
        [receipt.jobId,sha,JSON.stringify(receipt),receipt.channels?JSON.stringify(receipt.channels):null,receipt.channels?nationalDigest(receipt.channels):null]);
      await c.query(`UPDATE rockdev.national_manual_feature_jobs SET completed_at=clock_timestamp(),lease_id=NULL,lease_until=NULL WHERE id=$1`,[receipt.jobId]);
      return {replayed:false};
    });
  }
  async items(profileId:string,client:Pick<PoolClient,"query">=this.pool) {
    const rows=await client.query<{example_id:string;evidence_sha256:string;source_kind:string;truth:boolean;spatial_block:string;feature_sha256:string;channels:unknown}>(`
      SELECT c.id example_id,r.request_sha256 evidence_sha256,'CANDIDATE_LABEL' source_kind,r.label='POSITIVE' truth,
        c.spatial_block,c.feature_sha256,c.evidence->'terrainChannels' channels
      FROM rockdev.national_detector_candidates c JOIN rockdev.national_detector_jobs j ON j.id=c.job_id
      JOIN rockdev.national_effective_reviews r ON r.candidate_id=c.id AND r.label<>'UNSURE'
      WHERE j.profile_id=$1 AND j.stage='COMPLETED' AND ${nationalUnsuppressed}
      UNION ALL
      SELECT f.job_id,f.receipt_sha256,'MANUAL_BOULDER',true,'EPSG:'||j.crs||':'||j.cell_x||':'||j.cell_y,f.feature_sha256,f.channels
      FROM rockdev.national_manual_features f JOIN rockdev.national_manual_feature_jobs j ON j.id=f.job_id
      JOIN rockdev.boulders c ON c.id=j.boulder_id AND c.geometry_revision=j.geometry_revision
      WHERE j.profile_id=$1 AND f.channels IS NOT NULL AND ${eligibleManual}
      ORDER BY example_id LIMIT 2001`,[profileId]);
    if(rows.rows.length>2000)fail("training_extent_too_large","choose a smaller source/profile geography for at most 2,000 training examples");
    return rows.rows.map(r=>NationalTrainingItemSchema.parse({exampleId:r.example_id,evidenceSha256:r.evidence_sha256,
      sourceKind:r.source_kind,truth:r.truth,spatialBlock:r.spatial_block,partition:nationalPartition(r.spatial_block),
      featureSha256:r.feature_sha256,channels:r.channels}));
  }
  async freeze(profileId:string,actor:string) {
    return this.tx(async c=>{
      const profile=(await c.query<{profile:NationalDetectorProfile;profile_sha256:string}>("SELECT profile,profile_sha256 FROM rockdev.national_detector_profiles WHERE id=$1",[profileId])).rows[0];
      if(!profile)fail("profile_missing","choose an existing national source profile");
      const items=await this.items(profileId,c);
      if(!nationalTrainingReady(items))fail("training_not_ready","training needs 300 examples, at least 60 of each class, and both classes in spatially separate training and holdout blocks");
      const id=nationalUuid(`national-snapshot:${nationalDigest({profileSha256:profile.profile_sha256,items})}`);
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`national-training:${profile.profile_sha256}`]);
      const prior=(await c.query<{snapshot_sha256:string}>("SELECT snapshot_sha256 FROM rockdev.national_detector_training_snapshots WHERE id=$1",[id])).rows[0];
      if(prior)return {snapshotId:id,snapshotSha256:prior.snapshot_sha256,examples:items.length};
      const pending=await c.query(`SELECT w.snapshot_id FROM rockdev.national_training_work w JOIN rockdev.national_detector_training_snapshots t
        ON t.id=w.snapshot_id WHERE t.profile_sha256=$1 AND w.completed_at IS NULL`,[profile.profile_sha256]);
      if(pending.rowCount)fail("training_pending","this geography already has a queued or running training snapshot");
      const snapshot=NationalTrainingSnapshotSchema.parse({schemaVersion:1,contract:"topomare.rockdev.national-training-snapshot.v1",snapshotId:id,
        profile:profile.profile,profileSha256:profile.profile_sha256,cutoffAt:new Date().toISOString(),items});
      const sha=nationalDigest(snapshot);
      await c.query(`INSERT INTO rockdev.national_detector_training_snapshots(id,source_manifest_sha256,profile_sha256,algorithm_sha256,snapshot_sha256,snapshot,created_by)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,[snapshot.snapshotId,profile.profile.sourceManifestSha256,profile.profile_sha256,profile.profile.algorithmSha256,sha,JSON.stringify(snapshot),actor]);
      await c.query("INSERT INTO rockdev.national_training_work(snapshot_id) VALUES($1)",[snapshot.snapshotId]);
      return {snapshotId:snapshot.snapshotId,snapshotSha256:sha,examples:items.length};
    });
  }
  async claim() {
    return this.tx(async c=>{
      const row=(await c.query<{snapshot:NationalTrainingSnapshot;snapshot_sha256:string}>(`SELECT t.snapshot,t.snapshot_sha256
        FROM rockdev.national_training_work w JOIN rockdev.national_detector_training_snapshots t ON t.id=w.snapshot_id
        JOIN rockdev.national_source_releases s ON s.manifest_sha256=t.source_manifest_sha256
        JOIN rockdev.national_processing_control control ON control.territory=s.manifest->>'territory'
        WHERE NOT control.paused AND w.completed_at IS NULL AND w.retry_after<=clock_timestamp()
          AND (w.lease_until IS NULL OR w.lease_until<clock_timestamp()) ORDER BY t.created_at,t.id FOR UPDATE OF w SKIP LOCKED LIMIT 1`)).rows[0];
      if(!row)return;
      const lease=randomUUID();
      await c.query(`UPDATE rockdev.national_training_work SET lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes',attempts=attempts+1 WHERE snapshot_id=$1`,[row.snapshot.snapshotId,lease]);
      return NationalTrainingWorkSchema.parse({snapshot:row.snapshot,snapshotSha256:row.snapshot_sha256,leaseId:lease});
    });
  }
  async stale(snapshot:NationalTrainingSnapshot,client:Pick<PoolClient,"query">=this.pool) {
    const current=new Map((await this.items(snapshot.profile.profileId,client)).map(i=>[i.exampleId,nationalDigest(i)]));
    return snapshot.items.some(i=>current.get(i.exampleId)!==nationalDigest(i));
  }
  async publish(input:unknown,leaseId:string) {
    const receipt=NationalModelReceiptSchema.parse(input),sha=nationalDigest(receipt);
    return this.tx(async c=>{
      const prior=(await c.query<{receipt_sha256:string}>("SELECT receipt_sha256 FROM rockdev.national_detector_models WHERE snapshot_id=$1",[receipt.snapshotId])).rows[0];
      if(prior){if(prior.receipt_sha256!==sha)fail("model_conflict","snapshot already binds a different model");return {replayed:true};}
      const row=(await c.query<{snapshot:NationalTrainingSnapshot;snapshot_sha256:string;lease_id:string;valid:boolean}>(`SELECT t.snapshot,t.snapshot_sha256,w.lease_id,w.lease_until>clock_timestamp() valid
        FROM rockdev.national_training_work w JOIN rockdev.national_detector_training_snapshots t ON t.id=w.snapshot_id WHERE w.snapshot_id=$1 FOR UPDATE OF w`,[receipt.snapshotId])).rows[0];
      if(!row?.valid||row.lease_id!==leaseId)fail("lease_conflict","training publication requires the current lease");
      if(row.snapshot_sha256!==receipt.snapshotSha256||row.snapshot.profileSha256!==receipt.profileSha256||
        nationalDigest(receipt.model)!==receipt.modelSha256||receipt.seed!==Number.parseInt(receipt.snapshotSha256.slice(0,8),16)||
        !nationalTrainingReady(row.snapshot.items))fail("model_binding","model differs from the frozen spatial training evidence");
      // Recompute every holdout prediction using the independently implemented TypeScript reader.
      const actual=nationalModelMetrics(receipt.model,row.snapshot.items);
      if(nationalDigest(actual)!==nationalDigest(receipt.holdout))fail("model_metrics","reported holdout metrics differ from independent evaluation");
      const gate=actual.predictedPositives>=100&&actual.precision>=.75&&!(await this.stale(row.snapshot,c));
      await c.query(`INSERT INTO rockdev.national_detector_models(snapshot_id,receipt_sha256,receipt,gate_passed) VALUES($1,$2,$3,$4)`,[receipt.snapshotId,sha,JSON.stringify(receipt),gate]);
      await c.query(`UPDATE rockdev.national_training_work SET completed_at=clock_timestamp(),lease_id=NULL,lease_until=NULL,failure_code=NULL WHERE snapshot_id=$1`,[receipt.snapshotId]);
      return {replayed:false,gatePassed:gate};
    });
  }
  async activate(snapshotId:string,actor:string) {
    return this.tx(async c=>{
      const row=(await c.query<{snapshot:NationalTrainingSnapshot;gate_passed:boolean}>(`SELECT t.snapshot,m.gate_passed FROM rockdev.national_detector_models m
        JOIN rockdev.national_detector_training_snapshots t ON t.id=m.snapshot_id WHERE m.snapshot_id=$1`,[snapshotId])).rows[0];
      if(!row?.gate_passed||await this.stale(row.snapshot,c))fail("model_gate","activation needs current field evidence, 100 holdout predictions and at least 75% precision");
      const id=randomUUID();await c.query(`INSERT INTO rockdev.national_model_activations(id,snapshot_id,actor_user_id) VALUES($1,$2,$3)`,[id,snapshotId,actor]);
      await c.query('INSERT INTO rockdev.national_model_ranking_work(snapshot_id) VALUES($1) ON CONFLICT DO NOTHING',[snapshotId]);
      return {activationId:id,snapshotId};
    });
  }
  async activeModels(profileIds:string[]) {
    if(!profileIds.length)return new Map<string,NationalModelReceipt>();
    const rows=await this.pool.query<{snapshot:NationalTrainingSnapshot;receipt:NationalModelReceipt}>(`SELECT DISTINCT ON (t.profile_sha256) t.snapshot,m.receipt
      FROM rockdev.national_model_activations a JOIN rockdev.national_detector_models m ON m.snapshot_id=a.snapshot_id
      JOIN rockdev.national_detector_training_snapshots t ON t.id=m.snapshot_id
      WHERE t.snapshot->'profile'->>'profileId'=ANY($1::text[]) ORDER BY t.profile_sha256,a.activated_at DESC,a.id DESC`,[profileIds]);
    const result=new Map<string,NationalModelReceipt>();
    for(const row of rows.rows)if(!(await this.stale(row.snapshot)))result.set(row.snapshot.profile.profileId,row.receipt);
    return result;
  }
  async status() {
    const row=(await this.pool.query<{snapshot:NationalTrainingSnapshot;receipt:NationalModelReceipt|null;gate_passed:boolean|null}>(`
      SELECT t.snapshot,m.receipt,m.gate_passed FROM rockdev.national_detector_training_snapshots t
      LEFT JOIN rockdev.national_detector_models m ON m.snapshot_id=t.id ORDER BY t.created_at DESC,t.id DESC LIMIT 1`)).rows[0];
    if(!row)return undefined;
    const stale=await this.stale(row.snapshot),models=await this.activeModels([row.snapshot.profile.profileId]);
    return {activeModelVersion:models.get(row.snapshot.profile.profileId)?.model.modelVersion??null,
      trainingSnapshot:{snapshotId:row.snapshot.snapshotId,examples:row.snapshot.items.length,positive:row.snapshot.items.filter(i=>i.truth).length,
        negative:row.snapshot.items.filter(i=>!i.truth).length,manualBoulders:row.snapshot.items.filter(i=>i.sourceKind==='MANUAL_BOULDER').length,
        trained:Boolean(row.receipt),stale,ready:!stale&&nationalTrainingReady(row.snapshot.items)},
      activationGate:{requiredPredictedPositives:100 as const,requiredPrecision:.75 as const,predictedPositives:row.receipt?.holdout.predictedPositives??0,
        precision:row.receipt?.holdout.precision??0,ready:!stale&&(row.gate_passed??false)}};
  }
  async administration() {
    const profiles=await this.pool.query<{id:string;title:string;territory:string;created_at:Date;source_manifest_sha256:string;profile_sha256:string}>(`
      SELECT p.id,s.manifest->>'title' title,s.manifest->>'territory' territory,p.created_at,p.source_manifest_sha256,p.profile_sha256
      FROM rockdev.national_detector_profiles p JOIN rockdev.national_source_releases s ON s.manifest_sha256=p.source_manifest_sha256
      ORDER BY p.created_at DESC,p.id LIMIT 100`);
    const output=[];
    for(const p of profiles.rows) {
      const items=await this.items(p.id),models=(await this.pool.query<{snapshot:NationalTrainingSnapshot;receipt:NationalModelReceipt|null;gate_passed:boolean|null;active:boolean}>(`
        SELECT t.snapshot,m.receipt,m.gate_passed,t.id=(SELECT a.snapshot_id FROM rockdev.national_model_activations a JOIN rockdev.national_detector_training_snapshots chosen ON chosen.id=a.snapshot_id
          WHERE chosen.profile_sha256=t.profile_sha256 ORDER BY a.activated_at DESC,a.id DESC LIMIT 1) active
        FROM rockdev.national_detector_training_snapshots t LEFT JOIN rockdev.national_detector_models m ON m.snapshot_id=t.id
        WHERE t.profile_sha256=$1 ORDER BY t.created_at DESC,t.id DESC LIMIT 5`,[p.profile_sha256])).rows;
      output.push({profileId:p.id,title:p.title,territory:p.territory,sourceManifestSha256:p.source_manifest_sha256,profileSha256:p.profile_sha256,
        examples:items.length,positive:items.filter(i=>i.truth).length,negative:items.filter(i=>!i.truth).length,
        manualBoulders:items.filter(i=>i.sourceKind==="MANUAL_BOULDER").length,trainingReady:nationalTrainingReady(items),
        models:await Promise.all(models.map(async m=>({snapshotId:m.snapshot.snapshotId,modelVersion:m.receipt?.model.modelVersion??null,
          precision:m.receipt?.holdout.precision??0,predictedPositives:m.receipt?.holdout.predictedPositives??0,
          gatePassed:m.gate_passed??false,active:m.active??false,stale:await this.stale(m.snapshot)})))});
    }
    return {profiles:output};
  }
}

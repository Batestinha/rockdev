import { createHash, randomUUID } from "node:crypto";
import {
  canonicalJson, NationalDetectorSourceSchema, NationalDetectorProfileSchema, NationalDetectorWorkSchema,
  NationalDetectorRunSchema, NationalDetectorStageReceiptSchema, RockdevDetectorCandidatesResponseSchema,
  RockdevDetectorMapPageSchema,
  RockdevDetectorCandidateReviewV3RequestSchema,
  type NationalModelReceipt,
  type NationalDetectorWork, type NationalDetectorProfile, type NationalDetectorSource,
} from "@topomare/rockdev-contracts";
import { z } from "zod";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import { detectorFieldTimeViolation } from "./operational-detector-service.js";

export const nationalDigest = (value: unknown) => createHash("sha256").update(canonicalJson(value)).digest("hex");
export function nationalUuid(key: string): string {
  const b = createHash("sha256").update(key).digest().subarray(0,16);
  b[6] = (b[6]! & 15) | 80; b[8] = (b[8]! & 63) | 128;
  const h = b.toString("hex"); return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
export class NationalDetectorError extends Error {
  constructor(readonly code:string, message:string) {super(message);}
}
function fail(code:string, message:string):never {throw new NationalDetectorError(code,message);}
const stages = ["ACQUIRE","PREPARE","SCAN","PUBLISH","COMPLETED"] as const;
type CandidateQuery={west:number;south:number;east:number;north:number;minimumScore?:number|undefined;status?:string|undefined;limit:number;offset:number};
type CandidateModels=(profileIds:string[])=>Promise<Map<string,NationalModelReceipt>>;
export function nationalHalo(profile:NationalDetectorProfile):number {
  const c=profile.configuration;
  // Two descents cover all seeds competing at an owned landing; component
  // blocks, landing patches and derivative/channel context are also retained.
  return Math.max(256,Math.ceil((2*c.descent.maximumTraceMetres+c.minimumCandidateSeparationMetres+
    Math.SQRT2*64+2*Math.max(c.landing.patchRadiusMetres,c.descent.corridorHalfWidthMetres)+32)/2)*2);
}
// Apply suppression at read/training time as well as publication. Later human
// decisions therefore affect old runs without changing retained evidence.
// The lateral lookup below starts with actual negative reviews. A spatial
// scan followed by a review lookup for every nearby unreviewed candidate is
// needlessly expensive, especially before any field reviews exist.
export const nationalUnsuppressed = `NOT EXISTS (
  SELECT 1 FROM rockdev.development_place_containers p WHERE (p.lifecycle IN ('BUSTED','ARCHIVED') OR p.tombstoned_at IS NOT NULL) AND ST_DWithin(p.footprint::geography,c.location::geography,250))
  AND NOT EXISTS (SELECT 1 FROM rockdev.boulders b WHERE b.place_epoch=2
    AND (b.archived_at IS NOT NULL OR b.tombstoned_at IS NOT NULL OR b.standalone_lifecycle IN ('BUSTED','ARCHIVED'))
    AND ST_DWithin(b.location::geography,c.location::geography,250))
  AND NOT EXISTS (SELECT 1 FROM rockdev.detector_field_negative_suppressions_v4 n
    WHERE ST_DWithin(n.location::geography,c.location::geography,250))
  AND NOT EXISTS (SELECT 1 FROM
    (SELECT candidate_id FROM rockdev.national_effective_reviews WHERE label='NEGATIVE' OFFSET 0) nr
    CROSS JOIN LATERAL (SELECT id,location FROM rockdev.national_detector_candidates
      WHERE id=nr.candidate_id OFFSET 0) nc
    WHERE nc.id<>c.id AND ST_DWithin(nc.location::geography,c.location::geography,250))`;

export class NationalDetectorService {
  constructor(private readonly pool:DatabasePool) {}
  private async transaction<T>(fn:(client:PoolClient)=>Promise<T>):Promise<T> {
    const c=await this.pool.connect(); try {await c.query("BEGIN");const v=await fn(c);await c.query("COMMIT");return v;}
    catch(e){await c.query("ROLLBACK");throw e;}finally{c.release();}
  }
  async register(sourceInput:unknown, profileInput:unknown, actorUserId:string|null, client?:PoolClient) {
    const source=NationalDetectorSourceSchema.parse(sourceInput), profile=NationalDetectorProfileSchema.parse(profileInput);
    const sourceSha=nationalDigest(source), profileSha=nationalDigest(profile);
    if(profile.sourceManifestSha256!==sourceSha || nationalDigest(profile.configuration)!==profile.configurationSha256)
      fail("digest_mismatch","source and configuration must match the immutable profile digests");
    const register=async (c:PoolClient)=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`national-register:${source.sourceId}:${source.sourceVersion}`]);
      await c.query(`INSERT INTO rockdev.national_source_releases(source_id,source_version,manifest_sha256,manifest)
        VALUES($1,$2,$3,$4::jsonb) ON CONFLICT DO NOTHING`,[source.sourceId,source.sourceVersion,sourceSha,JSON.stringify(source)]);
      const retained=await c.query<{manifest_sha256:string}>(`SELECT manifest_sha256 FROM rockdev.national_source_releases WHERE source_id=$1 AND source_version=$2`,[source.sourceId,source.sourceVersion]);
      if(retained.rows[0]?.manifest_sha256!==sourceSha) fail("source_conflict","source version already identifies different immutable inputs");
      const region=await c.query<{valid:boolean}>(`SELECT ST_IsValid(g) AND NOT ST_IsEmpty(g) AND ST_CoveredBy(g,ST_GeomFromGeoJSON($2)) AS valid
        FROM (SELECT ST_GeomFromGeoJSON($1) g) q`,[JSON.stringify(profile.geography),JSON.stringify(source.coverage)]);
      if(!region.rows[0]?.valid) fail("profile_geography_invalid","profile geography must lie within the source coverage");
      await c.query(`INSERT INTO rockdev.national_detector_profiles(id,source_manifest_sha256,profile,profile_sha256,geography,created_by)
        VALUES($1,$2,$3::jsonb,$4,ST_GeomFromGeoJSON($5),$6) ON CONFLICT DO NOTHING`,
        [profile.profileId,sourceSha,JSON.stringify(profile),profileSha,JSON.stringify(profile.geography),actorUserId]);
      const stored=await c.query<{profile_sha256:string}>("SELECT profile_sha256 FROM rockdev.national_detector_profiles WHERE id=$1",[profile.profileId]);
      if(stored.rows[0]?.profile_sha256!==profileSha) fail("profile_conflict","profile ID already identifies different immutable parameters");
      const cells=new Set<string>();
      for(const a of source.assets) {
        const [w,s,e,n]=a.metricBounds;
        if((e-w)*(n-s)>100_000_000) fail("source_asset_extent","individual fine terrain assets must be bounded to 100 km²");
        for(let x=Math.floor(w/2000);x<Math.ceil(e/2000);x++)for(let y=Math.floor(s/2000);y<Math.ceil(n/2000);y++)cells.add(`${x}:${y}`);
        if(cells.size>100_000)fail("cell_budget","source exceeds the national cell queue bound");
      }
      let queued=0;
      for(const cell of [...cells].sort()) {
        const [x,y]=cell.split(":").map(Number) as [number,number], crs=Number(source.nativeCrs.slice(5));
        const jobKey=nationalDigest({sourceSha,profileSha,algorithm:profile.algorithmSha256,crs,x,y,size:2000});
        const result=await c.query(`INSERT INTO rockdev.national_detector_jobs
          (id,job_key,source_id,source_version,profile_id,territory,crs,cell_x,cell_y,halo_metres)
          SELECT $1,$2,$3,$4,$5,$6,$7,$8,$9,$10 WHERE ST_Intersects(
            ST_Transform(ST_MakeEnvelope($8*2000,$9*2000,($8+1)*2000,($9+1)*2000,$7),4326),ST_GeomFromGeoJSON($11))
          ON CONFLICT(job_key) DO NOTHING`,[nationalUuid(jobKey),jobKey,source.sourceId,source.sourceVersion,profile.profileId,
            source.territory,crs,x,y,nationalHalo(profile),JSON.stringify(profile.geography)]);
        queued+=result.rowCount??0;
      }
      return {sourceManifestSha256:sourceSha,profileSha256:profileSha,queued};
    };
    return client?register(client):this.transaction(register);
  }
  async pending():Promise<boolean> {
    return (await this.pool.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.national_detector_jobs j
      JOIN rockdev.national_processing_control p USING(territory) WHERE NOT p.paused AND j.stage<>'COMPLETED'
      AND j.retry_after<=clock_timestamp() AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())) pending`)).rows[0]!.pending;
  }
  async claim():Promise<NationalDetectorWork|undefined> {
    return this.transaction(async c=>{
      const job=await c.query<{id:string;territory:string}>(`SELECT j.id,j.territory FROM rockdev.national_detector_jobs j
        JOIN rockdev.national_processing_control p USING(territory)
        WHERE NOT p.paused AND j.stage<>'COMPLETED' AND j.retry_after<=clock_timestamp()
          AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())
        ORDER BY p.priority+least(100000,floor(extract(epoch FROM clock_timestamp()-p.last_claim_at)/300)) DESC,
          p.last_claim_at,j.queued_at,j.job_key FOR UPDATE OF j,p SKIP LOCKED LIMIT 1`);
      if(!job.rows[0])return;
      const lease=randomUUID();
      await c.query(`UPDATE rockdev.national_detector_jobs SET lease_id=$2,lease_until=clock_timestamp()+interval '5 minutes',
        attempts=attempts+1 WHERE id=$1`,[job.rows[0].id,lease]);
      await c.query(`UPDATE rockdev.national_processing_control SET last_claim_at=clock_timestamp() WHERE territory=$1`,[job.rows[0].territory]);
      return this.work(c,job.rows[0].id,lease);
    });
  }
  private async work(c:PoolClient,id:string,lease:string):Promise<NationalDetectorWork> {
    const row=(await c.query<{id:string;job_key:string;stage:string;crs:number;cell_x:number;cell_y:number;halo_metres:number;
      manifest:NationalDetectorSource;profile:NationalDetectorProfile}>(`SELECT j.*,s.manifest,p.profile FROM rockdev.national_detector_jobs j
      JOIN rockdev.national_source_releases s USING(source_id,source_version)
      JOIN rockdev.national_detector_profiles p ON p.id=j.profile_id WHERE j.id=$1`,[id])).rows[0]!;
    return NationalDetectorWorkSchema.parse({schemaVersion:1,contract:"topomare.rockdev.national-detector-work.v1",
      jobId:id,jobKey:row.job_key,leaseId:lease,stage:row.stage,source:row.manifest,profile:row.profile,
      cell:{crs:`EPSG:${row.crs}`,x:row.cell_x,y:row.cell_y,sizeMetres:2000,
        bounds:[row.cell_x*2000,row.cell_y*2000,(row.cell_x+1)*2000,(row.cell_y+1)*2000],haloMetres:row.halo_metres}});
  }
  async heartbeat(jobId:string,leaseId:string):Promise<boolean> {
    const r=await this.pool.query(`UPDATE rockdev.national_detector_jobs j SET lease_until=clock_timestamp()+interval '5 minutes'
      FROM rockdev.national_processing_control p WHERE j.id=$1 AND j.lease_id=$2 AND j.lease_until>clock_timestamp()
      AND p.territory=j.territory AND NOT p.paused AND j.stage<>'COMPLETED' RETURNING j.id`,[jobId,leaseId]);
    return r.rowCount===1;
  }
  async failed(jobId:string,leaseId:string,code:string) {
    await this.pool.query(`UPDATE rockdev.national_detector_jobs SET lease_id=NULL,lease_until=NULL,
      retry_after=clock_timestamp()+least(3600,60*greatest(1,attempts))*interval '1 second',failure_code=$3
      WHERE id=$1 AND lease_id=$2`,[jobId,leaseId,code.slice(0,120)]);
  }
  async advance(input:unknown) {
    const receipt=NationalDetectorStageReceiptSchema.parse(input);
    if(receipt.stage==="COMPLETED")fail("invalid_stage","completed work has no further stage receipt");
    const identity={jobId:receipt.jobId,stage:receipt.stage,artifacts:receipt.artifacts};
    if(nationalDigest(identity)!==receipt.receiptSha256)fail("digest_mismatch","stage receipt digest is invalid");
    return this.transaction(async c=>{
      const job=(await c.query<{stage:typeof receipt.stage;lease_id:string;valid:boolean}>(`SELECT stage,lease_id,lease_until>clock_timestamp() valid
        FROM rockdev.national_detector_jobs WHERE id=$1 FOR UPDATE`,[receipt.jobId])).rows[0];
      const prior=(await c.query<{receipt_sha256:string}>(`SELECT receipt_sha256 FROM rockdev.national_detector_receipts WHERE job_id=$1 AND stage=$2`,[receipt.jobId,receipt.stage])).rows[0];
      if(prior) {
        if(prior.receipt_sha256!==receipt.receiptSha256) fail("receipt_conflict","stage already has different immutable evidence");
        return {replayed:true};
      }
      if(!job?.valid || job.lease_id!==receipt.leaseId || job.stage!==receipt.stage)fail("lease_conflict","job lease or stage changed");
      const work=await this.work(c,receipt.jobId,receipt.leaseId);
      if(receipt.stage==="ACQUIRE") {
        const [w,s,e,n]=work.cell.bounds,h=work.cell.haloMetres;
        const required=[...work.source.assets.filter(a=>a.metricBounds[0]<e+h&&a.metricBounds[2]>w-h&&a.metricBounds[1]<n+h&&a.metricBounds[3]>s-h),work.source.access]
          .map(({fileName,sha256,byteSize})=>({fileName,sha256,byteSize})).sort((a,b)=>a.fileName.localeCompare(b.fileName));
        if(nationalDigest([...receipt.artifacts].sort((a,b)=>a.fileName.localeCompare(b.fileName)))!==nationalDigest(required))
          fail("receipt_artifacts","acquisition receipt must bind every required source checksum");
      } else {
        const names=receipt.stage==="PREPARE"?["access.geojson","analysis.tif","aoi.geojson","configuration.json"]:["run.json"];
        if(canonicalJson(receipt.artifacts.map(a=>a.fileName).sort())!==canonicalJson(names))
          fail("receipt_artifacts","stage receipt must bind its complete artifact inventory");
      }
      if(receipt.stage==="PUBLISH" && !(await c.query("SELECT job_id FROM rockdev.national_detector_runs WHERE job_id=$1",[receipt.jobId])).rowCount)
        fail("run_missing","publication requires a validated run");
      await c.query(`INSERT INTO rockdev.national_detector_receipts(job_id,stage,receipt_sha256,receipt) VALUES($1,$2,$3,$4::jsonb)`,
        [receipt.jobId,receipt.stage,receipt.receiptSha256,JSON.stringify(identity)]);
      const next=stages[stages.indexOf(receipt.stage)+1]!;
      await c.query(`UPDATE rockdev.national_detector_jobs SET stage=$2,failure_code=NULL,
        completed_at=CASE WHEN $2='COMPLETED' THEN clock_timestamp() END,
        lease_id=CASE WHEN $2='COMPLETED' THEN NULL ELSE lease_id END,
        lease_until=CASE WHEN $2='COMPLETED' THEN NULL ELSE lease_until END WHERE id=$1`,[receipt.jobId,next]);
      return {replayed:false};
    });
  }
  async publish(input:unknown,leaseId:string) {
    const run=NationalDetectorRunSchema.parse(input),digest=nationalDigest(run);
    return this.transaction(async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('national-detector-publication',0))");
      const prior=(await c.query<{run_sha256:string}>("SELECT run_sha256 FROM rockdev.national_detector_runs WHERE job_id=$1",[run.jobId])).rows[0];
      if(prior) {if(prior.run_sha256!==digest)fail("run_conflict","job has different retained output");return {replayed:true};}
      const j=(await c.query<{lease_id:string;valid:boolean;stage:string}>(`SELECT lease_id,stage,lease_until>clock_timestamp() valid
        FROM rockdev.national_detector_jobs WHERE id=$1 FOR UPDATE`,[run.jobId])).rows[0];
      if(!j?.valid || j.lease_id!==leaseId || j.stage!=="PUBLISH")fail("lease_conflict","publication requires the current lease and completed scan");
      const work=await this.work(c,run.jobId,leaseId);
      if(run.jobKey!==work.jobKey || run.algorithmSha256!==work.profile.algorithmSha256 ||
        run.profileDigest!==work.profile.configurationSha256 || run.sourceManifestSha256!==work.profile.sourceManifestSha256)
        fail("run_binding_mismatch","run differs from its source, algorithm or profile");
      const scanned=(await c.query<{receipt:{artifacts:{sha256:string;byteSize:number}[]}}>(
        "SELECT receipt FROM rockdev.national_detector_receipts WHERE job_id=$1 AND stage='SCAN'",[run.jobId])).rows[0]?.receipt.artifacts[0];
      const encoded=Buffer.from(JSON.stringify(run));
      if(!scanned||scanned.sha256!==createHash("sha256").update(encoded).digest("hex")||scanned.byteSize!==encoded.length)
        fail("run_digest_mismatch","published output differs from the completed scan artifact");
      await c.query(`INSERT INTO rockdev.national_detector_runs(job_id,run_sha256,generated_at,candidate_count) VALUES($1,$2,$3,$4)`,[run.jobId,digest,run.generatedAt,run.candidates.length]);
      const keys=new Set<string>();
      for(const p of run.candidates) {
        const [x,y]=p.metricLocation;
        if(Math.floor(x/2000)!==work.cell.x || Math.floor(y/2000)!==work.cell.y || keys.has(p.stableGridKey))fail("candidate_ownership","candidate ownership or identity is invalid");
        keys.add(p.stableGridKey);
        const valid=(await c.query<{valid:boolean}>(`SELECT ST_DWithin(ST_Transform(ST_SetSRID(ST_Point($1,$2),$3),4326)::geography,
          ST_GeomFromGeoJSON($4)::geography,0.1) AND ST_Covers(ST_GeomFromGeoJSON($5),ST_GeomFromGeoJSON($4)) valid`,
          [x,y,Number(work.cell.crs.slice(5)),JSON.stringify(p.location),JSON.stringify(work.profile.geography)])).rows[0]?.valid;
        if(!valid) fail("candidate_location","candidate coordinates or profile geography do not match");
        await c.query(`INSERT INTO rockdev.national_detector_candidates(id,job_id,stable_grid_key,evidence,location,feature_sha256,spatial_block)
          VALUES($1,$2,$3,$4::jsonb,ST_GeomFromGeoJSON($5),$6,$7)`,[nationalUuid(`${run.jobKey}:${p.stableGridKey}`),run.jobId,p.stableGridKey,
            JSON.stringify(p),JSON.stringify(p.location),nationalDigest(p.terrainChannels),`${work.cell.crs}:${work.cell.x}:${work.cell.y}`]);
      }
      return {replayed:false};
    });
  }
  private async candidateRows(q:CandidateQuery,models?:CandidateModels,compact=false,candidateId?:string) {
    const profiles=(await this.pool.query<{id:string}>(`SELECT p.id FROM rockdev.national_detector_profiles p
      WHERE p.geography && ST_MakeEnvelope($1,$2,$3,$4,4326) AND EXISTS(SELECT 1 FROM rockdev.national_model_activations a
        JOIN rockdev.national_detector_training_snapshots t ON t.id=a.snapshot_id WHERE t.profile_sha256=p.profile_sha256) LIMIT 101`,[q.west,q.south,q.east,q.north])).rows;
    if(profiles.length>100)fail('viewport_too_large','Zoom in to rank candidates from fewer source geographies');
    const active=models?await models(profiles.map(p=>p.id)):new Map<string,NationalModelReceipt>();
    // The heuristic index can serve the first page without sorting/detoasting
    // the whole viewport when no model is active. Keep model-backed ordering.
    const score=active.size?"COALESCE(prediction.ensemble_score,c.heuristic_score)":"c.heuristic_score";
    const status=`CASE review.label WHEN 'POSITIVE' THEN 'CONFIRMED' WHEN 'NEGATIVE' THEN 'NEGATIVE'
      ELSE ${active.size?"CASE WHEN prediction.heuristic_score>=.35 AND prediction.model_score>=.5 AND prediction.ensemble_score>=.55 THEN 'MODEL_PREDICTED' ELSE 'UNREVIEWED' END":"'UNREVIEWED'"} END`;
    // Keep the completed job lookup dependent on the candidate. Queue growth
    // otherwise makes PostgreSQL underestimate visible rows and sort the whole
    // viewport instead of reading the score index until the page is full.
    const rows=await this.pool.query<{id:string;location:unknown;job_id:string;evidence:Record<string,unknown>;generated_at:Date;profile_id:string;
      profile:NationalDetectorProfile;source_id:string;source_version:string;spatial_block:string;label:string|null;
      candidate_status:string;model_score:number|null;ensemble_score:number}>(`SELECT ${compact?'c.id,ST_AsGeoJSON(c.location)::json location':'c.*,r.generated_at,j.profile_id,j.source_id,j.source_version,p.profile,review.label'},
        ${status} candidate_status,prediction.model_score,${score} ensemble_score
      FROM rockdev.national_detector_candidates c JOIN rockdev.national_detector_runs r ON r.job_id=c.job_id
      JOIN LATERAL (SELECT * FROM rockdev.national_detector_jobs WHERE id=c.job_id AND stage='COMPLETED' OFFSET 0) j ON true
      JOIN rockdev.national_detector_profiles p ON p.id=j.profile_id
      LEFT JOIN rockdev.national_effective_reviews review ON review.candidate_id=c.id AND review.label<>'UNSURE'
      LEFT JOIN rockdev.national_candidate_predictions prediction ON prediction.candidate_id=c.id AND prediction.snapshot_id=ANY($9::uuid[])
      WHERE j.stage='COMPLETED' AND c.location && ST_MakeEnvelope($1,$2,$3,$4,4326)
        AND ($10::uuid IS NULL OR c.id=$10)
        AND ${score}>=$5
        AND ($6::text IS NULL OR ${status}=$6) AND ${nationalUnsuppressed}
        AND NOT EXISTS (SELECT 1 FROM rockdev.national_detector_candidates newer
          JOIN rockdev.national_detector_jobs nj ON nj.id=newer.job_id
          WHERE nj.stage='COMPLETED' AND ST_DWithin(newer.location::geography,c.location::geography,12)
            AND (nj.queued_at,nj.job_key,newer.id)>(j.queued_at,j.job_key,c.id)
            AND NOT EXISTS(SELECT 1 FROM rockdev.national_detector_reviews own WHERE own.candidate_id=c.id AND own.label<>'UNSURE'))
      ORDER BY ensemble_score DESC,c.id LIMIT $7 OFFSET $8`,[q.west,q.south,q.east,q.north,q.minimumScore??0,q.status??null,q.limit+1,q.offset,[...active.values()].map(m=>m.snapshotId),candidateId??null]);
    return rows;
  }
  async mapCandidates(q:CandidateQuery,models?:CandidateModels) {
    const rows=await this.candidateRows(q,models,true);
    return RockdevDetectorMapPageSchema.parse({candidates:rows.rows.slice(0,q.limit).map(r=>({
      candidateId:r.id,location:r.location,candidateKind:'CLIFF_TOE',status:r.candidate_status,ensembleScore:r.ensemble_score,
    })),...(rows.rows.length>q.limit?{nextCursor:String(q.offset+q.limit)}:{})});
  }
  async candidate(candidateId:string,models?:CandidateModels) {
    const point=(await this.pool.query<{x:number;y:number}>(
      'SELECT ST_X(location) x,ST_Y(location) y FROM rockdev.national_detector_candidates WHERE id=$1',[candidateId])).rows[0];
    if(!point)return;
    return (await this.candidates({west:point.x-0.000001,south:point.y-0.000001,east:point.x+0.000001,north:point.y+0.000001,limit:1,offset:0},models,candidateId)).candidates[0];
  }
  async candidates(q:CandidateQuery,models?:CandidateModels,candidateId?:string) {
    const rows=await this.candidateRows(q,models,false,candidateId);
    return RockdevDetectorCandidatesResponseSchema.parse({candidates:rows.rows.slice(0,q.limit).map(r=>{
      const e=r.evidence;
      return {candidateId:r.id,runId:r.job_id,detectorKind:"CLIFF_TOE_APRON",candidateKind:"CLIFF_TOE",
        location:e.location,footprint:e.footprint,status:r.candidate_status,
        heuristicScore:e.weightedScore,ensembleScore:r.ensemble_score,...(r.model_score!==null?{modelScore:r.model_score}:{}),reasonCodes:e.reasonCodes,featureComplete:true,
        generatedAt:r.generated_at.toISOString(),profileId:r.profile_id,profileDigest:r.profile.configurationSha256,
        componentScores:e.componentScores,sourceCliff:e.sourceCliff,descent:e.descent,landing:e.landing,nearestWay:e.nearestWay,
        nationalSource:{sourceId:r.source_id,sourceVersion:r.source_version,spatialBlock:r.spatial_block,algorithm:"CLIFF_TOE_APRON_GRID_V2"}};
    }),...(rows.rows.length>q.limit?{nextCursor:String(q.offset+q.limit)}:{})});
  }
  async review(actorUserId:string,input:unknown) {
    const request=RockdevDetectorCandidateReviewV3RequestSchema.parse(input);
    const sha=nationalDigest(request);
    return this.transaction(async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`national-review:${request.candidateId}`]);
      const existing=(await c.query<{reviewed_at:Date}>(`SELECT reviewed_at FROM rockdev.national_detector_reviews WHERE candidate_id=$1 AND actor_user_id=$2 AND request_sha256=$3`,[request.candidateId,actorUserId,sha])).rows[0];
      const present=(at:Date,replayed:boolean)=>({schemaVersion:4 as const,contract:"topomare.rockdev.detector-review.v4" as const,
        reviewPolicyVersion:2 as const,candidateId:request.candidateId,actor:{kind:"PLATFORM_USER" as const,subject:actorUserId},
        label:request.label,resolved:request.label!=="UNSURE",reviewedAt:at.toISOString(),replayed});
      if(existing)return present(existing.reviewed_at,true);
      const row=(await c.query<{id:string;longitude:number;latitude:number}>(`SELECT id,ST_X(location) longitude,ST_Y(location) latitude
        FROM rockdev.national_detector_candidates c WHERE id=$1 AND ${nationalUnsuppressed}`,[request.candidateId])).rows[0];
      if(!row)fail("candidate_not_reviewable","candidate is missing or covered by a blocked place or negative observation");
      if((await c.query("SELECT id FROM rockdev.national_detector_reviews WHERE candidate_id=$1 AND label<>'UNSURE'",[request.candidateId])).rowCount)
        fail("candidate_resolved","candidate already has its first decisive field label");
      if(request.label!=="UNSURE") {
        const evidence=(await c.query<{captured_at:Date}>(`SELECT captured_at FROM rockdev.detector_evidence_photos
          WHERE id=$1 AND national_candidate_id=$2 AND uploader_user_id=$3`,[request.evidenceId,request.candidateId,actorUserId])).rows[0];
        if(!evidence)fail("evidence_not_owned","decisive review requires this reviewer's pixel-verified candidate photograph");
        const violation=detectorFieldTimeViolation(new Date(),evidence.captured_at,new Date(request.observation.observedAt));
        if(violation)fail(violation,"photo and fresh browser GPS must describe the same field observation");
        const d=(await c.query<{metres:number}>(`SELECT ST_Distance(ST_SetSRID(ST_Point($1,$2),4326)::geography,
          ST_GeomFromGeoJSON($3)::geography) metres`,[row.longitude,row.latitude,JSON.stringify(request.observation.location)])).rows[0]!.metres;
        if(d>50)fail("gps_too_far","browser GPS observation is more than 50 metres from the candidate");
      }
      const result=await c.query<{reviewed_at:Date}>(`INSERT INTO rockdev.national_detector_reviews
        (id,candidate_id,actor_user_id,label,evidence_photo_id,request_sha256,request) VALUES($1,$2,$3,$4,$5,$6,$7::jsonb) RETURNING reviewed_at`,
        [randomUUID(),request.candidateId,actorUserId,request.label,request.label==="UNSURE"?null:request.evidenceId,sha,JSON.stringify(request)]);
      return present(result.rows[0]!.reviewed_at,false);
    });
  }
  async correct(actorUserId:string,input:unknown) {
    const body=z.object({mutationId:z.string().uuid(),reviewId:z.string().uuid(),priorCorrectionId:z.string().uuid().nullable(),
      reason:z.string().trim().min(10).max(1000),review:RockdevDetectorCandidateReviewV3RequestSchema}).strict().parse(input);
    const sha=nationalDigest(body);
    return this.transaction(async c=>{
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`national-correction:${body.reviewId}`]);
      const retained=(await c.query<{request_sha256:string}>("SELECT request_sha256 FROM rockdev.national_review_corrections WHERE id=$1",[body.mutationId])).rows[0];
      if(retained){if(retained.request_sha256!==sha)fail("review_conflict","correction ID already binds other evidence");return {correctionId:body.mutationId,replayed:true};}
      const review=(await c.query<{candidate_id:string}>("SELECT candidate_id FROM rockdev.national_detector_reviews WHERE id=$1 AND label<>'UNSURE'",[body.reviewId])).rows[0];
      if(review?.candidate_id!==body.review.candidateId)fail("review_conflict","correction must bind the original decisive candidate review");
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`national-review:${review.candidate_id}`]);
      const latest=(await c.query<{id:string}>("SELECT id FROM rockdev.national_review_corrections WHERE review_id=$1 ORDER BY corrected_at DESC,id DESC LIMIT 1",[body.reviewId])).rows[0];
      if((latest?.id??null)!==body.priorCorrectionId)fail("review_conflict","a later correction must be read before changing this label");
      const request=body.review;
      if(request.label!=="UNSURE") {
        const photo=(await c.query<{captured_at:Date}>(`SELECT captured_at FROM rockdev.detector_evidence_photos
          WHERE id=$1 AND national_candidate_id=$2 AND uploader_user_id=$3`,[request.evidenceId,request.candidateId,actorUserId])).rows[0];
        if(!photo)fail("evidence_not_owned","a corrected field label needs the reviewer's verified candidate photograph");
        const violation=detectorFieldTimeViolation(new Date(),photo.captured_at,new Date(request.observation.observedAt));
        if(violation)fail(violation,"correction photograph and fresh GPS must describe the same field visit");
        const distance=(await c.query<{metres:number}>(`SELECT ST_Distance(location::geography,ST_GeomFromGeoJSON($2)::geography) metres
          FROM rockdev.national_detector_candidates WHERE id=$1`,[request.candidateId,JSON.stringify(request.observation.location)])).rows[0];
        if(!distance||distance.metres>50)fail("gps_too_far","correction GPS is more than 50 metres from the candidate");
      }
      await c.query(`INSERT INTO rockdev.national_review_corrections(id,review_id,prior_correction_id,actor_user_id,label,reason,request_sha256,request)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8)`,[body.mutationId,body.reviewId,body.priorCorrectionId,actorUserId,request.label,body.reason,sha,JSON.stringify(body)]);
      return {correctionId:body.mutationId,replayed:false};
    });
  }
  async progress() {
    const rows=await this.pool.query(`SELECT p.territory,p.paused,p.priority,
      count(j.id)::integer total,count(j.id) FILTER(WHERE j.stage='COMPLETED')::integer completed,
      count(j.id) FILTER(WHERE j.lease_until>clock_timestamp())::integer active,
      count(j.id) FILTER(WHERE j.failure_code IS NOT NULL)::integer failed
      FROM rockdev.national_processing_control p LEFT JOIN rockdev.national_detector_jobs j USING(territory)
      GROUP BY p.territory,p.paused,p.priority ORDER BY p.territory`);
    return rows.rows;
  }
  async status() {
    const territories=await this.progress();
    const counts=(await this.pool.query<{candidates:number;featureComplete:number;resolved:number;positive:number;negative:number}>(`
      SELECT count(*)::integer candidates,count(*)::integer "featureComplete",count(r.id)::integer resolved,
        count(r.id) FILTER(WHERE r.label='POSITIVE')::integer positive,count(r.id) FILTER(WHERE r.label='NEGATIVE')::integer negative
      FROM rockdev.national_detector_candidates c JOIN rockdev.national_detector_jobs j ON j.id=c.job_id
      LEFT JOIN rockdev.national_effective_reviews r ON r.candidate_id=c.id AND r.label<>'UNSURE'
      WHERE j.stage='COMPLETED' AND ${nationalUnsuppressed}`)).rows[0]!;
    const latest=(await this.pool.query<{job_id:string}>(`SELECT r.job_id FROM rockdev.national_detector_runs r
      JOIN rockdev.national_detector_jobs j ON j.id=r.job_id WHERE j.stage='COMPLETED' ORDER BY generated_at DESC LIMIT 1`)).rows[0];
    return {schemaVersion:4,contract:"topomare.rockdev.detector-status.v4",territories,
      hasCandidates:counts.candidates>0,state:counts.candidates>0?"FIELD_REVIEW":territories.some(t=>t.active>0)?"SCANNING":
        territories.some(t=>t.total>0)?"READY_FOR_SCAN":"UNSEEDED",area:null,sourceReleaseId:null,
      latestRunId:latest?.job_id??null,activeModelVersion:null,counts,trainingSnapshot:null,
      activationGate:{requiredPredictedPositives:100,requiredPrecision:0.75,predictedPositives:0,precision:0,ready:false},failure:null};
  }
}

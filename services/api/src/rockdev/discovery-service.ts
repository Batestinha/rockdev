import {ScannerShadowEvaluationPayloadV1Schema} from '@topomare/rockdev-contracts';
import {activeDetectorSelection,assertDetectorQualifications} from './scanner-detector-service.js';
import {registerReadyPointCells,type IncrementalSourceBinding} from './incremental-source-service.js';
import {pendingPhysicalPlaceMatches} from './discovery-place-matching.js';
import {reconcilePhysicalPlaceMatches} from './physical-place-stage.js';
import {freezeJobPriority,refreshCellPriority,pendingPriorityInputRefresh,queuePriorityInputRefresh,finishPriorityEvaluation,hasDynamicPriorityRules} from './discovery-priority-service.js';
import {pendingScratchRetention,pendingTemporaryArtifacts} from './discovery-storage-service.js';
import { publishMapProducts } from "./discovery-map-publication.js";
import {pendingImageryOverviews,queueImageryOverviews,publishImageryOverview} from './imagery-overview-publication.js';
import {ImageryOverviewPayloadSchema} from '@topomare/rockdev-contracts';
import { MapPublicationPayloadSchema } from "@topomare/rockdev-contracts";
import {gunzipSync} from "node:zlib";
import { readFile } from "node:fs/promises";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import {
  DiscoveryScannerHistorySchema,DiscoveryPointExcerptSchema,DiscoveryCandidateSchema, DiscoveryMapPageSchema, DiscoveryMapQuerySchema, DiscoveryPublishSchema,
  DiscoveryScanReceiptSchema, DiscoverySourceRegistrationSchema, DiscoveryWorkSchema,
  DiscoverySourceWorkPayloadSchema,DiscoverySourceReceiptSchema,DiscoveryPriorityReceiptSchema,
  DiscoveryWorkerProgressSchema,type DiscoveryWorkerProgress,
  type DiscoveryCandidate, type DiscoveryNativeRun, type DiscoveryScanPayload, type DiscoveryWork,
} from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";
import { discoveryDigest, discoveryFail, discoveryTransaction, discoveryUuid } from "./discovery-support.js";
import {assessDiscoveryCandidate,candidateImportSources,candidateProvenance,matchDiscoveryObject,scannerAreaType} from "./discovery-candidate-support.js";
import {scanningCellPreparations,scanningLock,captureScanPolicyInputs,policyMaskForCell} from './scanning-plan-service.js';
import {pendingPolygonReplacements,queuePolygonReplacements,polygonCandidateExclusions} from './discovery-polygon-policy.js';
import {reconcileScanningProgress} from './scanning-progress-service.js';
import {pendingSettlementRescan,queueSettlementRescan} from './settlement-rescan.js';
import { DiscoveryLearningService } from "./discovery-learning-service.js";
import { NationalAcquisitionService } from "./national-acquisition-service.js";
import { discoveryModelRevision, pendingDiscoveryReconciliation, reconcileDiscoveryScans } from "./discovery-scan-reconciliation.js";
import { pendingHumanFindSources,queueHumanFindSources,type HumanFindScanCause } from "./discovery-human-finds.js";
import { NationalRawAssetsService } from "./national-raw-assets-service.js";
import { pendingDiscoveryContextRefresh, refreshDiscoveryContexts } from "./discovery-context-service.js";
import { validateDiscoveryScanReceipt } from "./discovery-scan-validation.js";
import { discoveryScanConfiguration as scanConfiguration, discoveryPointPolicy } from "./discovery-scan-policy.js";

import {pendingManualDiscoveryScans,queueManualDiscoveryScans,refreshManualDiscoveryCells} from "./discovery-scan-controls.js";
import {budgetMapRead} from './map-read-budget.js';
import {allowedImportCountryKeys,isCountryScopedImport} from './import-country-scope.js';
import {applyUseFeedback,pendingUseFeedback,discoveryFeedbackPolicy,admitRockfallArea} from './discovery-use-feedback.js';

const CELL=512,HALO=256;
type JobRow={id:string;job_key:string;kind:DiscoveryWork["kind"];payload:DiscoveryWork["payload"];
  work_sha256:string;checkpoint:unknown;state:string;lease_id:string|null;lease_until:Date|null};
type CandidateRow={reviewed_place_id?:string|null;place_lifecycle?:DiscoveryCandidate["status"]|null;id:string;object_id:string;job_id:string|null;kind:DiscoveryCandidate["candidateKind"];
  modality:"LIDAR"|"VISUAL"|"EXTERNAL";pipeline?:string;engine:string;source_id:string;source_sha256:string;score:number;payload:Record<string,unknown>;
  location:unknown;footprint:unknown;excluded:boolean;created_at:Date;presence?:string;revision?:number;modalities?:string[];geology?:unknown;geological_gate?:unknown;exclusion_reasons?:unknown};

/** Bounded scheduler probe; maintenance may independently require a worker. */
export async function pendingRunnableDiscoveryWork(pool:DatabasePool):Promise<boolean> {
  return (await pool.query<{pending:boolean}>(`SELECT EXISTS(SELECT 1 FROM rockdev.discovery_jobs j
      JOIN rockdev.national_processing_control p USING(territory) WHERE NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='SCAN' AND r.job_id=j.id) AND (rockdev.scanning_job_allowed(j) OR
        j.kind='PUBLISH_IMAGERY_OVERVIEW' AND rockdev.imagery_overview_parent_valid(j.payload))
      AND (NOT p.paused OR j.kind IN ('PUBLISH_MAP_LAYERS','PUBLISH_IMAGERY_OVERVIEW','REFRESH_PRIORITIES','TRAIN','EVALUATE')) AND (j.territory<>'MAINLAND' OR j.kind IN ('REGISTER_SOURCE','PUBLISH_MAP_LAYERS','PUBLISH_IMAGERY_OVERVIEW','REFRESH_PRIORITIES','TRAIN','EVALUATE') OR rockdev.discovery_automatic_scanning() OR rockdev.discovery_manual_job(j)) AND j.state IN ('QUEUED','RUNNING')
      AND j.retry_after<=clock_timestamp() AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())
      AND (j.kind NOT IN ('TRAIN','EVALUATE') OR NOT EXISTS(SELECT 1 FROM rockdev.discovery_learning_control l WHERE l.modality=coalesce(j.payload#>>'{snapshot,modality}',CASE WHEN j.payload->>'contract'='rockdev.scanner-shadow-evaluation.v1' THEN 'LIDAR' END) AND l.paused))) pending`)).rows[0]!.pending;
}

/** Whether this cell of this source already has a live or finished scan by the
 * current scanner revision. Human finds reuse it instead of queuing another. */
async function cellScannedByCurrentRevision(c:PoolClient,sourceId:string,crs:number,bounds:readonly number[],manifestSha256:string) {
  return Boolean((await c.query(`SELECT 1 FROM rockdev.discovery_scan_footprints f JOIN rockdev.discovery_jobs j ON j.id=f.job_id
    WHERE f.cell_key=md5(jsonb_build_array($1::text,$2::int,$3::jsonb)::text) AND f.source_manifest_sha256=$4
      AND j.kind='SCAN' AND j.state IN ('COMPLETED','NO_DATA','QUEUED','RUNNING')
      AND j.payload->'configuration'->>'scannerRevision' IS NOT DISTINCT FROM rockdev.discovery_current_scanner_revision() LIMIT 1`,
    [sourceId,crs,JSON.stringify(bounds),manifestSha256])).rowCount);
}

/** The candidate rows a map shows: the current scanner revision's LiDAR proposals and the active import snapshots,
 * minus removed, reviewed and linked objects and NEGATIVE canary cells (boulder-free by choice: their candidates measure
 * the scanner's false-positive density for the health card, and are not leads for review). Shared by the map read and
 * the map summary index (discovery-map-index.ts), so counts and markers agree. Reads the scanner revision setting. */
export const VISIBLE_MAP_CANDIDATES=`(EXISTS(SELECT 1 FROM rockdev.discovery_scan_revision_bindings binding WHERE binding.job_id=discovery_candidates.job_id AND rockdev.discovery_visible_scanner_revision(binding.revision_id)) AND modality='LIDAR'
          OR pipeline<>'LIDAR_SCANNER' AND import_snapshot_id IN (SELECT DISTINCT ON(a.pipeline) a.snapshot_id FROM rockdev.candidate_import_activations a
            JOIN rockdev.candidate_pipelines p ON p.key=a.pipeline AND p.enabled ORDER BY a.pipeline,a.id DESC))
        AND NOT EXISTS(SELECT 1 FROM rockdev.opportunity_outcomes consumed WHERE consumed.object_id=discovery_candidates.object_id AND consumed.outcome='SUCCEEDED')
        AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_candidate_removals removed WHERE removed.object_id=discovery_candidates.object_id)
        AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_reviewed_objects review WHERE review.object_id=discovery_candidates.object_id)
        AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_boulder_links link WHERE link.object_id=discovery_candidates.object_id)
        AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_objects o WHERE o.id=discovery_candidates.object_id AND o.boulder_id IS NOT NULL)
        AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_canary_cells canary WHERE canary.kind='NEGATIVE'
          AND canary.cell_x=floor(ST_X(ST_Transform(discovery_candidates.location,3763))/512)::int
          AND canary.cell_y=floor(ST_Y(ST_Transform(discovery_candidates.location,3763))/512)::int)`;
/** The sources a map marker names: its own pipeline, then the import pipelines merged into it. */
export function markerSourceKeys(payload:Record<string,unknown>):string[]{
  return [...new Set([String(payload.pipeline??'LIDAR_SCANNER'),...(Array.isArray(payload.importPipelines)?payload.importPipelines.filter((v):v is string=>typeof v==='string'):[])])];
}

type MapMarkerRow={id:string;object_id:string;kind:string;location:unknown;footprint:unknown;score:number;presence:string|null;modalities:string[];geological_decision:string;payload:Record<string,unknown>};
async function mapRowsInImportCountries(rows:readonly MapMarkerRow[]){
  const points=new Map(rows.filter(r=>markerSourceKeys(r.payload).every(isCountryScopedImport)).map(r=>[r.id,(r.location as {coordinates:[number,number]}).coordinates]));
  const allowed=await allowedImportCountryKeys('OSM_FEATURES',points);
  return allowed?rows.filter(r=>!points.has(r.id)||allowed.has(r.id)):rows;
}
function mapMarkers(rows:readonly MapMarkerRow[],sourceLabels:ReadonlyMap<string,string>){
  return rows.map(r=>({candidateId:r.id,objectId:r.object_id,candidateKind:r.kind,location:r.location,
      sourceSummaries:markerSourceKeys(r.payload).map(key=>({key,label:sourceLabels.get(key)??key})),
      score:r.score,modalities:r.modalities,geologicalDecision:r.geological_decision,status:r.payload.consumptionOutcome==='BUSTED'?'BUSTED':'UNREVIEWED',scannerRevision:r.payload.scannerRevision,superseded:r.payload.superseded,...(r.payload.detectionEvidence?{detectionEvidence:r.payload.detectionEvidence}:{}),...(r.payload.measurementStatus?{measurementStatus:r.payload.measurementStatus}:{}),
      ...candidateProvenance(r.payload),...(r.footprint?{footprint:r.footprint}:{})}));
}

export class DiscoveryService {
  readonly learning:DiscoveryLearningService;
  private statusRead:ReturnType<DiscoveryService['readStatus']>|undefined;
  private statusCache:{at:number;readAt:number;token:string|undefined;value:Awaited<ReturnType<DiscoveryService['readStatus']>>}|undefined;
  private statusGeneration=0;
  constructor(private readonly pool:DatabasePool,private readonly worker:{imageDigest?:string}={}) { this.learning=new DiscoveryLearningService(pool); }

  async register(raw:unknown,actor:string|null,client?:PoolClient,humanFind?:HumanFindScanCause,incremental?:IncrementalSourceBinding) {
    const registration=DiscoverySourceRegistrationSchema.parse(raw),source=registration.source;
    if(registration.modality!=="LIDAR")discoveryFail("scanner_retired","Image scanning has been retired; only LiDAR sources can be scanned");
    const sha=discoveryDigest(source);
    const run=async(c:PoolClient)=>{
      await scanningLock(c);
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",[`discovery-source:${source.sourceId}:${source.sourceVersion}:${registration.modality}`]);
      const valid=(await c.query<{valid:boolean}>("SELECT ST_IsValid(g) AND NOT ST_IsEmpty(g) valid FROM (SELECT ST_GeomFromGeoJSON($1) g) q",[JSON.stringify(registration.geography)])).rows[0];
      if(!valid?.valid)discoveryFail("source_geography_invalid","source coverage must be a valid nonempty polygon");
      await c.query(`INSERT INTO rockdev.discovery_sources(manifest_sha256,source_id,source_version,modality,territory,manifest,geography,created_by)
        VALUES($1,$2,$3,$4,$5,$6,ST_GeomFromGeoJSON($7),$8) ON CONFLICT DO NOTHING`,
        [sha,source.sourceId,source.sourceVersion,registration.modality,registration.territory,JSON.stringify(source),JSON.stringify(registration.geography),actor]);
      const retained=(await c.query<{manifest_sha256:string}>("SELECT manifest_sha256 FROM rockdev.discovery_sources WHERE source_id=$1 AND source_version=$2 AND modality=$3",[source.sourceId,source.sourceVersion,registration.modality])).rows[0];
      if(retained?.manifest_sha256!==sha)discoveryFail("source_conflict","this source version already identifies different immutable bytes");
      if(incremental)await c.query(`INSERT INTO rockdev.discovery_incremental_sources(manifest_sha256,plan_id,cell_x,cell_y,inventory_proof,proof_sha256)
        VALUES($1,$2,$3,$4,$5,$6) ON CONFLICT DO NOTHING`,[sha,incremental.planId,incremental.x,incremental.y,JSON.stringify(incremental.proof),discoveryDigest(incremental.proof)]);
      const frozenInputs=registration.territory==='MAINLAND';
      const models=frozenInputs?{}:await this.learning.activeArtifacts(c),modelRevision=frozenInputs?'bootstrap':await discoveryModelRevision(c,"LIDAR"),cells=new Set<string>();
      const policyInputs=await captureScanPolicyInputs(c),settlementSnapshotId=policyInputs.settlementSnapshotId??undefined;
      // Registration preserves historical source manifests. Admission selects
      // exactly the activated engine, never a raster fallback for missing LAZ.
      if((policyInputs.engine==='POINT_CLOUD_V1')!==(source.format==='LAS_LAZ'))return {sourceManifestSha256:sha,queued:0};
      for(const a of source.assets) {
        const [w,s,e,n]=a.metricBounds;
        if((e-w)*(n-s)>100_000_000)discoveryFail("source_asset_extent","individual assets must be bounded to100km²");
        for(let x=Math.floor(w/CELL);x<Math.ceil(e/CELL);x++)for(let y=Math.floor(s/CELL);y<Math.ceil(n/CELL);y++)cells.add(`${x}:${y}`);
        if(cells.size>100_000)discoveryFail("source_cell_budget","source exceeds100000 bounded scan cells");
      }
      if(incremental){cells.clear();cells.add(`${incremental.x}:${incremental.y}`);}
      let queued=0;
      const refreshPriority=registration.territory==='MAINLAND'&&await hasDynamicPriorityRules(c);
      for(const cell of [...cells].sort()) {
        const [x,y]=cell.split(":").map(Number) as [number,number],bounds:[number,number,number,number]=[x*CELL,y*CELL,(x+1)*CELL,(y+1)*CELL];
        const preparations=frozenInputs?await scanningCellPreparations(c,x,y,registration.modality,sha):[null];
        for(const planned of preparations){
        // Completed evidence can remain compatible with an empty polygon mask;
        // every runnable scan carries its own frozen polygon policy. A human find
        // never adds a second scan of a cell: the post-scan place match (migration
        // 293) links the boulder to whichever scan of that cell completes.
        if(planned&&!incremental&&(await c.query(`SELECT 1 FROM rockdev.discovery_scan_footprints f
          JOIN rockdev.discovery_jobs j ON j.id=f.job_id WHERE f.cell_key=md5(jsonb_build_array($1::text,$2::int,$3::jsonb)::text)
            AND f.source_manifest_sha256=$4 AND j.state IN ('COMPLETED','NO_DATA','QUEUED','RUNNING')
            AND rockdev.scanning_payload_compatible(j.payload,$5,$6) LIMIT 1`,
          [source.sourceId,Number(source.nativeCrs.slice(5)),JSON.stringify(bounds),sha,JSON.stringify(planned.inputs),JSON.stringify(planned.mask)])).rowCount)continue;
        if(humanFind&&!planned&&await cellScannedByCurrentRevision(c,source.sourceId,Number(source.nativeCrs.slice(5)),bounds,sha))continue;
        const assets=source.assets.filter(a=>a.metricBounds[0]<bounds[2]+HALO&&a.metricBounds[2]>bounds[0]-HALO&&a.metricBounds[1]<bounds[3]+HALO&&a.metricBounds[3]>bounds[1]-HALO);
        const scanPolicyMask=planned?.mask??await policyMaskForCell(c,bounds,source.nativeCrs,HALO,policyInputs);
        const preparation={source:{...source,assets},cell:{bounds,haloMetres:HALO},sourceManifestSha256:sha,
          scanPolicyMask};
        const pointCloud=source.format==='LAS_LAZ';
        const detectors=pointCloud?(planned&&!humanFind?planned.inputs.detectors:await activeDetectorSelection(c)):undefined;
        const preferred=pointCloud?(await c.query<{stable_key:string}>(`SELECT DISTINCT candidate.stable_key FROM rockdev.discovery_candidates candidate
          WHERE candidate.engine='POINT_CLOUD_V1' AND candidate.location && ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,$5),4326)
            AND (NOT candidate.excluded OR EXISTS(SELECT 1 FROM rockdev.discovery_place_reviews r WHERE r.object_id=candidate.object_id)
              OR EXISTS(SELECT 1 FROM rockdev.discovery_boulder_links r WHERE r.object_id=candidate.object_id))
          ORDER BY candidate.stable_key LIMIT 1000`,[...bounds,Number(source.nativeCrs.slice(5))])).rows.map(r=>r.stable_key):undefined;
        let standaloneConfiguration:Record<string,string|number|boolean>|undefined;
        if(pointCloud&&(!planned||humanFind)){
          const revision=(await c.query<{id:string|null}>('SELECT rockdev.discovery_current_scanner_revision() id')).rows[0]!.id;
          if(!revision)discoveryFail('scanner_revision_required','Activate a retained point-cloud scanner revision before registering work');
          const key=discoveryDigest({sourceManifestSha256:sha,scannerRevision:revision,maskSha256:scanPolicyMask.sha256,
            ...(humanFind?{boulderId:humanFind.boulderId,geometryRevision:humanFind.geometryRevision}:{})});
          await c.query('INSERT INTO rockdev.discovery_registration_generations(request_sha256) VALUES($1) ON CONFLICT DO NOTHING',[key]);
          const generation=Number((await c.query<{generation:string}>('SELECT generation FROM rockdev.discovery_registration_generations WHERE request_sha256=$1',[key])).rows[0]!.generation);
          standaloneConfiguration={coverageVersion:'native-point-coverage-v1',resultGeneration:generation,scannerRevision:revision!};
        }
        const payload={terrain:preparation,...(detectors?{detectors}:{}),...(preferred?{preferredEvidenceKeys:preferred}:{}),
          configuration:{...(planned?.inputs.configuration??scanConfiguration),...standaloneConfiguration,preserveScenes:registration.priority>=50,
            modelRevision:planned?(planned.inputs.modelRevisions?.[registration.modality]??discoveryDigest(planned.inputs.models[registration.modality])):modelRevision,
            ...(pointCloud?{engine:'POINT_CLOUD_V1',pointPolicy:detectors?.policy??discoveryPointPolicy,policyVersion:'point-cloud-v1',modelRevision:'point-cloud-v1'}:{}),
            ...(humanFind?{humanFindBoulderId:humanFind.boulderId,humanFindGeometryRevision:humanFind.geometryRevision}:{})},
          models:pointCloud?{}:planned?planned.inputs.models.LIDAR:(models.lidar?{lidar:models.lidar}:{})};
        await assertDetectorQualifications(c,payload);
        const workSha=discoveryDigest({kind:"SCAN",payload});
        const canonical=pointCloud?(await c.query<{identity:string}>('SELECT rockdev.discovery_raw_scan_identity($1) identity',[JSON.stringify(payload)])).rows[0]!.identity:null;
        if(canonical)await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['native-scan:'+canonical]);
        const reused=canonical?(await c.query<{id:string}>(`SELECT j.id FROM rockdev.discovery_canonical_scans identity
          JOIN rockdev.discovery_jobs j ON j.id=identity.job_id WHERE identity.identity=$1 AND j.state IN('QUEUED','RUNNING','COMPLETED','NO_DATA')
          ORDER BY (j.state='COMPLETED') DESC,(j.state='RUNNING') DESC,j.queued_at,j.id LIMIT 1`,[canonical])).rows[0]?.id:undefined;
        const id=reused??discoveryUuid(workSha);
        const inserted=reused?{rowCount:0,rows:[]}:await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
          SELECT $1,$2,'SCAN',$3,$2,$4,$5 WHERE ST_Intersects(ST_Transform(ST_MakeEnvelope($6,$7,$8,$9,$10),4326),ST_GeomFromGeoJSON($11))
          ON CONFLICT(job_key) DO NOTHING RETURNING state`,[id,workSha,JSON.stringify(payload),registration.territory,registration.priority,...bounds,Number(source.nativeCrs.slice(5)),JSON.stringify(registration.geography)]);
        if(canonical&&(reused||inserted.rowCount||(await c.query("SELECT 1 FROM rockdev.discovery_jobs WHERE id=$1 AND state<>'CANCELLED'",[id])).rowCount)){
          await c.query('INSERT INTO rockdev.discovery_canonical_scans(identity,job_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[canonical,id]);
          await c.query(`INSERT INTO rockdev.discovery_scan_source_aliases(manifest_sha256,cell_x,cell_y,job_id,identity)
            VALUES($1,$2,$3,$4,$5) ON CONFLICT DO NOTHING`,[sha,x,y,id,canonical]);
        }
        queued+=inserted.rows.filter(row=>row.state==="QUEUED").length;
        if(inserted.rowCount)await new NationalRawAssetsService(this.pool).prepareScan(id,assets.filter(a=>a.acquisitionObjectKey).map(a=>a.sha256),c);
        if(refreshPriority&&inserted.rowCount)await refreshCellPriority(c,x,y);
        }
      }
      const currentSnapshotId=(await c.query<{snapshot_id:string}>(
        'SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active LIMIT 1')).rows[0]?.snapshot_id;
      if(!frozenInputs&&currentSnapshotId!==settlementSnapshotId)throw new Error('Mapped settlement snapshot changed during source registration; retry');
      if(settlementSnapshotId)await c.query(`INSERT INTO rockdev.discovery_settlement_rescans(snapshot_id,source_sha256)
        SELECT $1,$2 WHERE EXISTS(SELECT 1 FROM rockdev.discovery_exclusion_features f
          WHERE f.snapshot_id=$1 AND f.kind='SETTLEMENT' AND f.properties->>'verifiedFootprint'='true'
            AND ST_Intersects(f.geometry,ST_GeomFromGeoJSON($3))) ON CONFLICT DO NOTHING`,
        [settlementSnapshotId,sha,JSON.stringify(registration.geography)]);
      return {sourceManifestSha256:sha,queued};
    };
    return client?run(client):discoveryTransaction(this.pool,run);
  }

  async registerReadyCells(){return registerReadyPointCells(this.pool,(input,c,binding)=>this.register(input,null,c,undefined,binding));}
  async pending() {
    // Existing runnable work must not wait for national maintenance scans.
    // The worker still performs every admission and maintenance check in claim().
    if(await pendingRunnableDiscoveryWork(this.pool))return true;
    if(await pendingImageryOverviews(this.pool))return true;
    if(await pendingPolygonReplacements(this.pool))return true;
    if(await pendingSettlementRescan(this.pool))return true;
    if(await pendingPhysicalPlaceMatches(this.pool)||await pendingUseFeedback(this.pool)||await pendingPriorityInputRefresh(this.pool))return true;
    if(await discoveryTransaction(this.pool,client=>pendingDiscoveryContextRefresh(client)))return true;
    if(await pendingManualDiscoveryScans(this.pool))return true;
    if(await pendingHumanFindSources(this.pool)||await pendingDiscoveryReconciliation(this.pool)||await this.learning.pending())return true;
    return await pendingScratchRetention(this.pool)||await pendingTemporaryArtifacts(this.pool);
  }
  async claim(serviceClass:"foreground"|"background"="background",supportsImageryOverviews=false):Promise<DiscoveryWork|undefined> {
    const ready=await this.claimReady(serviceClass,supportsImageryOverviews);
    if(ready)return ready;
    await this.registerReadyCells();
    if(serviceClass==='background'&&supportsImageryOverviews)await discoveryTransaction(this.pool,queueImageryOverviews);
    await discoveryTransaction(this.pool,c=>queuePolygonReplacements(c));
    if(serviceClass==='background')await discoveryTransaction(this.pool,c=>queueSettlementRescan(c,input=>this.register(input,null,c)));
    await queuePriorityInputRefresh(this.pool);
    await discoveryTransaction(this.pool,c=>refreshDiscoveryContexts(c,{limit:200}));
    await new NationalAcquisitionService(this.pool).queueRegistration();
    await discoveryTransaction(this.pool,c=>queueHumanFindSources(c,(input,client,cause)=>this.register(input,null,client,cause)));
    await discoveryTransaction(this.pool,c=>reconcilePhysicalPlaceMatches(c,this.pool));
    await discoveryTransaction(this.pool,c=>applyUseFeedback(c,this.learning));
    await this.learning.schedule();
    await discoveryTransaction(this.pool,c=>reconcileDiscoveryScans(c));
    await discoveryTransaction(this.pool,c=>queueManualDiscoveryScans(c));
    await discoveryTransaction(this.pool,reconcileScanningProgress);
    return this.claimReady(serviceClass,supportsImageryOverviews);
  }
  private async claimReady(serviceClass:'foreground'|'background',supportsImageryOverviews:boolean):Promise<DiscoveryWork|undefined>{
    return discoveryTransaction(this.pool,async c=>{
      await c.query("SELECT pg_advisory_xact_lock_shared(hashtextextended('rockdev:discovery-context-sources',0))");
      // Enforce the shared heavy-worker limit across retries and job kinds, even with multiple worker processes.
      await c.query("SELECT pg_advisory_xact_lock(hashtextextended('discovery-single-heavy-work',0))");
      if((await c.query("SELECT 1 FROM rockdev.discovery_jobs WHERE lease_until>clock_timestamp() AND state='RUNNING' LIMIT 1")).rowCount)return;
      if(serviceClass==='background'&&(await c.query(`SELECT 1 FROM rockdev.discovery_jobs j
        WHERE rockdev.scanning_manual_only()
          AND j.state IN ('QUEUED','RUNNING') AND j.retry_after<=clock_timestamp()
          AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())
          AND rockdev.discovery_manual_job(j) AND rockdev.scanning_job_allowed(j) LIMIT 1`)).rowCount)return;
      const row=(await c.query<JobRow>(`SELECT j.* FROM rockdev.discovery_jobs j
        JOIN rockdev.national_processing_control p USING(territory)
        WHERE NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='SCAN' AND r.job_id=j.id) AND (rockdev.scanning_job_allowed(j) OR
          j.kind='PUBLISH_IMAGERY_OVERVIEW' AND $3::boolean AND rockdev.imagery_overview_parent_valid(j.payload))
          AND (NOT p.paused OR j.kind IN ('PUBLISH_MAP_LAYERS','PUBLISH_IMAGERY_OVERVIEW','REFRESH_PRIORITIES','TRAIN','EVALUATE')) AND (j.territory<>'MAINLAND' OR j.kind IN ('REGISTER_SOURCE','PUBLISH_MAP_LAYERS','PUBLISH_IMAGERY_OVERVIEW','REFRESH_PRIORITIES','TRAIN','EVALUATE') OR rockdev.discovery_automatic_scanning() OR rockdev.discovery_manual_job(j)) AND j.state IN ('QUEUED','RUNNING') AND j.retry_after<=clock_timestamp()
          AND (($2='foreground' AND rockdev.discovery_manual_job(j)) OR
            ($2='background' AND NOT rockdev.discovery_manual_job(j)))
          AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())
          AND (j.kind IN ('SCAN','REGISTER_SOURCE','PUBLISH_MAP_LAYERS','PUBLISH_IMAGERY_OVERVIEW','REFRESH_PRIORITIES') OR NOT EXISTS(SELECT 1 FROM rockdev.discovery_learning_control l
            WHERE l.modality=coalesce(j.payload#>>'{snapshot,modality}',CASE WHEN j.payload->>'contract'='rockdev.scanner-shadow-evaluation.v1' THEN 'LIDAR' END) AND l.paused))
        ORDER BY rockdev.discovery_manual_job(j) DESC,
          (j.kind IN ('TRAIN','EVALUATE')) DESC,
          (j.kind='REFRESH_PRIORITIES') DESC,
          (rockdev.discovery_manual_job(j) AND j.kind='PUBLISH_MAP_LAYERS') DESC,
          rockdev.discovery_job_request_at(j) ASC NULLS LAST,
          CASE WHEN rockdev.discovery_manual_job(j) THEN 0 ELSE (rockdev.discovery_geographic_job_order(j)->>'phase')::int END,
          CASE WHEN rockdev.discovery_manual_job(j) THEN 0 ELSE (rockdev.discovery_geographic_job_order(j)->>'band')::int END,
          CASE WHEN rockdev.discovery_manual_job(j) THEN 100 WHEN EXISTS(SELECT 1 FROM rockdev.scanning_control WHERE execution_id IS NOT NULL) THEN (rockdev.discovery_geographic_job_order(j)->>'score')::int ELSE j.priority+(rockdev.discovery_job_priority(j)->>'score')::int
            +floor(extract(epoch FROM clock_timestamp()-coalesce((SELECT s.queued_at FROM rockdev.discovery_jobs s
              WHERE j.kind='PUBLISH_MAP_LAYERS' AND s.id=(j.payload->>'scanJobId')::uuid),j.queued_at))/3600) END DESC,
          coalesce((rockdev.discovery_geographic_job_order(j)->>'distance')::float,0),
          (rockdev.catalog_scouting_job_priority(j)->>'score')::int DESC,
          rockdev.discovery_finish_rank(j,$1) DESC,
          j.queued_at,j.id
        FOR UPDATE OF j SKIP LOCKED LIMIT 1`,[this.worker.imageDigest??null,serviceClass,supportsImageryOverviews])).rows[0];
      if(!row)return;
      if((row.kind==="TRAIN"||row.kind==="EVALUATE")&&"snapshot" in row.payload&&await this.learning.isStale((row.payload as {snapshot:unknown}).snapshot,c)) {
        await c.query("UPDATE rockdev.discovery_jobs SET state='CANCELLED',failure_code='stale_training_evidence',lease_id=NULL,lease_until=NULL WHERE id=$1",[row.id]);return;
      }
      if(row.checkpoint&&this.worker.imageDigest) {
        const producer=(await c.query<{image_digest:string}>(`SELECT receipt->>'imageDigest' image_digest
          FROM rockdev.discovery_receipts WHERE job_id=$1 AND receipt->'checkpoint'=$2::jsonb
          ORDER BY created_at DESC,id DESC LIMIT 1`,[row.id,JSON.stringify(row.checkpoint)])).rows[0];
        if(producer?.image_digest!==this.worker.imageDigest) {
          // Keep the old receipt and artifact; a new executable starts fresh
          // instead of combining partial results from different worker images.
          await c.query("UPDATE rockdev.discovery_jobs SET checkpoint=NULL WHERE id=$1",[row.id]);
          row.checkpoint=null;
        }
      }
      if(row.kind!=='PUBLISH_IMAGERY_OVERVIEW')await freezeJobPriority(c,row.id);
      await c.query(`INSERT INTO rockdev.scanning_job_decisions(job_id,execution_id,stage_id,manual_request_ids,decision)
        SELECT $1,control.execution_id,p.stage_id,coalesce((SELECT array_agg(m.request_id) FROM rockdev.scanning_manual_cells m
          WHERE m.cell_x=floor((coalesce(j.payload->'terrain',j.payload->'imagery')->'cell'->'bounds'->>0)::float/512)::int
            AND m.cell_y=floor((coalesce(j.payload->'terrain',j.payload->'imagery')->'cell'->'bounds'->>1)::float/512)::int AND m.state IN ('PENDING','BLOCKED')),'{}'),rockdev.discovery_geographic_job_order(j)
        FROM rockdev.scanning_control control JOIN rockdev.discovery_jobs j ON j.id=$1
        LEFT JOIN rockdev.scanning_plan_cells p ON p.revision=control.revision
          AND p.cell_x=floor((coalesce(j.payload->'terrain',j.payload->'imagery')->'cell'->'bounds'->>0)::float/512)::int
          AND p.cell_y=floor((coalesce(j.payload->'terrain',j.payload->'imagery')->'cell'->'bounds'->>1)::float/512)::int
        WHERE control.execution_id IS NOT NULL AND j.kind<>'PUBLISH_IMAGERY_OVERVIEW' ON CONFLICT DO NOTHING`,[row.id]);
      const lease=randomUUID();const claimed=await c.query(`UPDATE rockdev.discovery_jobs SET state='RUNNING',lease_id=$2,
        lease_until=clock_timestamp()+interval '5 minutes',attempts=attempts+1,runtime_progress=NULL,progress_at=NULL WHERE id=$1 RETURNING state`,[row.id,lease]);
      if(claimed.rows[0]?.state!=="RUNNING")return;
      await refreshManualDiscoveryCells(c);
      return DiscoveryWorkSchema.parse({schemaVersion:6,contract:"topomare.rockdev.discovery-work.v6",jobId:row.id,leaseId:lease,
        jobKey:row.job_key,workSha256:row.work_sha256,kind:row.kind,payload:row.payload,...(row.checkpoint?{checkpoint:row.checkpoint}:{})});
    });
  }
  async heartbeat(jobId:string,leaseId:string,progress?:DiscoveryWorkerProgress) {
    const checked=progress?DiscoveryWorkerProgressSchema.parse(progress):null;
    const result=await this.pool.query(`UPDATE rockdev.discovery_jobs j SET lease_until=clock_timestamp()+interval '5 minutes',
      runtime_progress=coalesce($3::jsonb,j.runtime_progress),progress_at=CASE WHEN $3::jsonb IS NULL THEN j.progress_at ELSE clock_timestamp() END
      FROM rockdev.national_processing_control p WHERE j.id=$1 AND j.lease_id=$2 AND j.state='RUNNING'
      AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='SCAN' AND r.job_id=j.id)
      AND j.lease_until>clock_timestamp() AND j.territory=p.territory AND (NOT p.paused OR j.kind IN ('PUBLISH_MAP_LAYERS','PUBLISH_IMAGERY_OVERVIEW','REFRESH_PRIORITIES','TRAIN','EVALUATE'))
      AND (j.kind IN ('SCAN','REGISTER_SOURCE','PUBLISH_MAP_LAYERS','PUBLISH_IMAGERY_OVERVIEW','REFRESH_PRIORITIES') OR NOT EXISTS(SELECT 1 FROM rockdev.discovery_learning_control l
        WHERE l.modality=coalesce(j.payload#>>'{snapshot,modality}',CASE WHEN j.payload->>'contract'='rockdev.scanner-shadow-evaluation.v1' THEN 'LIDAR' END) AND l.paused)) RETURNING j.id`,[jobId,leaseId,checked?JSON.stringify(checked):null]);
    return result.rowCount===1;
  }
  async failed(jobId:string,leaseId:string,code:string) {
    await this.pool.query(`UPDATE rockdev.discovery_jobs SET state='QUEUED',lease_id=NULL,lease_until=NULL,
      retry_after=clock_timestamp()+CASE WHEN $3='RESOURCE_WAIT' THEN 30 ELSE least(3600,60*greatest(1,attempts)) END*interval '1 second',
      runtime_progress=CASE WHEN $3='RESOURCE_WAIT' THEN jsonb_build_object('stage','RESOURCE_WAIT','totalSteps',1,'completedSteps',0) ELSE runtime_progress END,
      failure_code=CASE WHEN $3='RESOURCE_WAIT' THEN NULL ELSE $3 END
      WHERE id=$1 AND lease_id=$2 AND state='RUNNING' AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='SCAN' AND r.job_id=$1)`,[jobId,leaseId,code.slice(0,120)]);
    return {recorded:true};
  }
  async publish(raw:unknown) {
    const request=DiscoveryPublishSchema.parse(raw),receiptSha=discoveryDigest(request.receipt),receiptId=discoveryUuid(`${request.jobId}:${receiptSha}`);
    if(this.worker.imageDigest&&request.receipt.imageDigest!==this.worker.imageDigest)
      discoveryFail("worker_image_binding","receipt was produced by a different worker image than the active release");
    return discoveryTransaction(this.pool,async c=>{
      await scanningLock(c);
      const job=(await c.query<JobRow>("SELECT * FROM rockdev.discovery_jobs WHERE id=$1 FOR UPDATE",[request.jobId])).rows[0];
      if(!job||job.work_sha256!==request.workSha256)discoveryFail("work_binding","receipt does not bind an issued immutable work item");
      if((await c.query("SELECT 1 FROM rockdev.discovery_receipts WHERE job_id=$1 AND receipt_sha256=$2",[job.id,receiptSha])).rowCount)return {recorded:true,replayed:true};
      if(!(await c.query("SELECT rockdev.discovery_scanner_job_active(j) AND NOT EXISTS(SELECT 1 FROM rockdev.scanning_work_retirements r WHERE r.kind='SCAN' AND r.job_id=j.id) active FROM rockdev.discovery_jobs j WHERE id=$1",[job.id])).rows[0]?.active)
        discoveryFail("scanner_retired","Image scanning has been retired");
      if(job.state!=="RUNNING"||job.lease_id!==request.leaseId||!job.lease_until||job.lease_until.getTime()<=Date.now())discoveryFail("lease_lost","work lease is no longer active");
      if(job.kind==="SCAN") {
        if((job.payload as DiscoveryScanPayload).detectors?.shadow)discoveryFail("shadow_publication_forbidden","Unqualified evaluations cannot publish discovery results");
        await assertDetectorQualifications(c,job.payload as DiscoveryScanPayload);
        const configuration=(job.payload as DiscoveryScanPayload).configuration;
        if(configuration.humanFindBoulderId&&!((await c.query(`SELECT 1 FROM rockdev.boulders
          WHERE id=$1 AND geometry_revision=$2 AND tombstoned_at IS NULL`,[configuration.humanFindBoulderId,configuration.humanFindGeometryRevision])).rowCount))
          discoveryFail("human_find_changed","the recorded boulder moved or was archived before this source scan completed");
      }
      const completed=request.receipt.status==="COMPLETED";
      if(!["PUBLISH_MAP_LAYERS","PUBLISH_IMAGERY_OVERVIEW","REFRESH_PRIORITIES"].includes(job.kind)&&(completed||request.receipt.status==="NO_DATA")) {
        const paused=await c.query(`SELECT 1 FROM rockdev.national_processing_control p WHERE p.territory=(SELECT territory FROM rockdev.discovery_jobs WHERE id=$1) AND p.paused AND $2 NOT IN ('TRAIN','EVALUATE')
          UNION ALL SELECT 1 FROM rockdev.discovery_learning_control l WHERE $2 IN ('TRAIN','EVALUATE') AND l.modality=$3 AND l.paused LIMIT 1`,
          [job.id,job.kind,"snapshot" in job.payload?job.payload.snapshot.modality:"scan" in job.payload?"LIDAR":null]);
        if(paused.rowCount)discoveryFail("lease_lost","processing was paused before publication; retained work can resume later");
      }
      const expected=job.kind==='PUBLISH_IMAGERY_OVERVIEW'?'topomare.rockdev.imagery-overview.v1':job.kind==="REFRESH_PRIORITIES"?"topomare.rockdev.priority-evaluation.v1":job.kind==="PUBLISH_MAP_LAYERS"?"topomare.rockdev.map-publication.v1":job.kind==="SCAN"?"topomare.rockdev.discovery-scan-receipt.v1":job.kind==="TRAIN"?"topomare.rockdev.discovery-training-receipt.v1":job.kind==="EVALUATE"?("scan" in job.payload?"topomare.rockdev.discovery-scan-receipt.v1":"topomare.rockdev.discovery-evaluation-receipt.v1"):"topomare.rockdev.discovery-source-receipt.v1";
      if(request.receipt.contract!==expected)discoveryFail("receipt_kind","receipt belongs to a different work kind");
      if(request.receipt.resources.cpuThreads!==1||request.receipt.resources.peakRssMiB>1792||request.receipt.resources.wallSeconds>1200)discoveryFail("resource_budget","receipt exceeded its worker resource budget");
      await c.query(`INSERT INTO rockdev.discovery_receipts(id,job_id,receipt_sha256,receipt,completed) VALUES($1,$2,$3,$4,$5)`,
        [receiptId,job.id,receiptSha,JSON.stringify(request.receipt),completed]);
      if(job.kind==="SCAN") {
        const receipt=DiscoveryScanReceiptSchema.parse(request.receipt);
        validateDiscoveryScanReceipt(job.payload as DiscoveryScanPayload,receipt);
        const artifacts=[...receipt.artifacts,...(receipt.checkpoint?[receipt.checkpoint]:[])];
        const verified=new Set<string>();
        for(const artifact of artifacts)if(!verified.has(artifact.sha256)){await this.learning.artifacts.verify(artifact);verified.add(artifact.sha256);}
        for(const empty of receipt.noData??[]) {
          if(empty.artifact.byteSize>65536)discoveryFail("scan_empty_evidence_size","empty-cell evidence exceeds its bound");
          const retained=JSON.parse(await readFile(await this.learning.artifacts.path(empty.artifact),"utf8"));
          if(discoveryDigest(retained)!==discoveryDigest(empty.evidence))discoveryFail("scan_empty_evidence_binding","empty-cell evidence differs from its native artifact");
        }
        if((job.payload as DiscoveryScanPayload).configuration.engine==='POINT_CLOUD_V1'){
          if(receipt.checkpoint){
            const checkpoint=JSON.parse(await readFile(await this.learning.artifacts.path(receipt.checkpoint),'utf8')) as Record<string,unknown>;
            if(checkpoint.contract!=='topomare.rockdev.point-cloud-checkpoint.v1'||checkpoint.workSha256!==job.work_sha256||checkpoint.workerImageDigest!==receipt.imageDigest)
              discoveryFail('point_checkpoint_binding','Checkpoint differs from the issued work or worker image');
          }
          for(const excerpt of receipt.pointExcerpts??[]){
            const bytes=await readFile(await this.learning.artifacts.path(excerpt.artifact));
            const data=JSON.parse(gunzipSync(bytes,{maxOutputLength:8*1024**2}).toString('utf8')) as Record<string,unknown>;
            if(data.contract!=='topomare.rockdev.point-cloud-excerpt.v1'||data.sourceSha256!==(job.payload as DiscoveryScanPayload).terrain!.sourceManifestSha256||
              data.stableKey!==excerpt.stableKey||data.retainedPoints!==excerpt.retainedPoints||data.originalPoints!==excerpt.originalPoints||data.thinned!==excerpt.thinned||
              !Array.isArray(data.points)||data.points.length!==excerpt.retainedPoints||data.points.length>16000)
              discoveryFail('point_excerpt_content','Point excerpt bytes differ from their candidate and source receipt');
          }
        }
        if(receipt.pointMeasurement){
          const {evidence,artifact}=receipt.pointMeasurement;
          const retained=JSON.parse(await readFile(await this.learning.artifacts.path(artifact),'utf8'));
          if(discoveryDigest(retained)!==discoveryDigest(evidence))discoveryFail('point_measurement_artifact','Point coverage differs from its retained artifact');
          if(completed){
            const [w,s,e,n]=evidence.coreBounds,crs=Number(evidence.crs.slice(5));
            // Historical column names remain compatible; measurement_kind
            // makes the count unit explicit to all new readers.
            await c.query(`INSERT INTO rockdev.discovery_scan_metrics(scan_job_id,source_sha256,native_crs,cell_x,cell_y,
              native_resolution,valid_core_pixels,total_core_pixels,geography,evidence,evidence_sha256,measurement_kind)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,ST_Multi(ST_Transform(ST_MakeEnvelope($9,$10,$11,$12,$3),4326)),$13,$14,'POINTS')
              ON CONFLICT DO NOTHING`,[job.id,evidence.sourceSha256,crs,Math.floor(w/512),Math.floor(s/512),evidence.meanPointSpacingMetres,
              evidence.eligibleCorePoints,evidence.totalCorePoints,w,s,e,n,JSON.stringify(evidence),discoveryDigest(evidence)]);
          }
        }
        for(const {evidence,artifact} of receipt.measurements??[]){
          const retained=JSON.parse(await readFile(await this.learning.artifacts.path(artifact),'utf8'));
          if(discoveryDigest(retained)!==discoveryDigest(evidence))discoveryFail('scan_measurement_artifact','Native measurement differs from its retained artifact');
          if(completed){
            const [w,s,e,n]=evidence.coreBounds,crs=Number(evidence.crs.slice(5));
            await c.query(`INSERT INTO rockdev.discovery_scan_metrics(scan_job_id,source_sha256,native_crs,cell_x,cell_y,
              native_resolution,valid_core_pixels,total_core_pixels,geography,evidence,evidence_sha256)
              VALUES($1,$2,$3,$4,$5,$6,$7,$8,ST_Multi(ST_Transform(ST_MakeEnvelope($9,$10,$11,$12,$3),4326)),$13,$14)
              ON CONFLICT DO NOTHING`,[job.id,evidence.sourceSha256,crs,Math.floor(w/512),Math.floor(s/512),evidence.resolutionMetres,
              evidence.validCorePixels,evidence.totalCorePixels,w,s,e,n,JSON.stringify(evidence),discoveryDigest(evidence)]);
            const stats=evidence.terrainStatistics;
            if(stats)await c.query(`INSERT INTO rockdev.discovery_priority_terrain_facts(scan_job_id,source_sha256,cell_x,cell_y,
              mean_slope_degrees,roughness_metres,valid_pixels) VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,
              [job.id,evidence.sourceSha256,Math.floor(w/512),Math.floor(s/512),stats.meanSlopeDegrees,stats.roughnessMetres,stats.validPixels]);
          }
        }
        if(receipt.status==='NO_DATA')for(const {evidence} of receipt.noData??[]){
          const [w,s,e,n]=evidence.coreBounds,crs=Number(evidence.crs.slice(5));
          await c.query(`INSERT INTO rockdev.discovery_scan_metrics(scan_job_id,source_sha256,native_crs,cell_x,cell_y,
            native_resolution,valid_core_pixels,total_core_pixels,geography,evidence,evidence_sha256)
            VALUES($1,$2,$3,$4,$5,$6,0,$7,ST_Multi(ST_Transform(ST_MakeEnvelope($8,$9,$10,$11,$3),4326)),$12,$13)
            ON CONFLICT DO NOTHING`,[job.id,evidence.sourceSha256,crs,Math.floor(w/512),Math.floor(s/512),evidence.resolutionMetres,
            Math.round(512/evidence.resolutionMetres)**2,w,s,e,n,JSON.stringify(evidence),discoveryDigest(evidence)]);
        }
        if(completed) {
          const payload=DiscoveryWorkSchema.parse({schemaVersion:6,contract:"topomare.rockdev.discovery-work.v6",jobId:job.id,leaseId:request.leaseId,jobKey:job.job_key,workSha256:job.work_sha256,kind:job.kind,payload:job.payload}).payload;
          if(!("configuration" in payload))discoveryFail("scan_payload","scan payload is unavailable");
          for(const run of receipt.runs) {
            const source=run.modality==="LIDAR"?(payload as DiscoveryScanPayload).terrain:(payload as DiscoveryScanPayload).imagery;
            if(!source||source.source.sourceId!==run.sourceEvidence.sourceId||source.sourceManifestSha256!==run.sourceEvidence.sourceSha256||
              source.source.nativeCrs!==run.sourceEvidence.crs)discoveryFail("scan_source_binding","scan evidence differs from its issued source manifest");
            await this.publishRun(c,job.id,run,source.cell.bounds);
          }
          for(const scene of receipt.scenes??[])await this.learning.registerScene(scene,c,true);
        }
      } else if(job.kind==="REGISTER_SOURCE") {
        const payload=DiscoverySourceWorkPayloadSchema.parse(job.payload),receipt=DiscoverySourceReceiptSchema.parse(request.receipt);
        if(receipt.cellId!==payload.cellId||receipt.receiptSha256!==payload.receipt.receiptSha256)
          discoveryFail("registration_binding","source registration differs from its verified acquisition receipt");
        const cell=(await c.query<{valid:boolean}>(`SELECT acquisition_job_id=$2 AND state IN ('REGISTER','COMPLETED')
          AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_source_acquisitions a WHERE a.cell_id=$1) valid FROM rockdev.national_acquisition_cells WHERE id=$1 FOR UPDATE`,[payload.cellId,payload.receipt.jobId])).rows[0];
        if(!cell?.valid)discoveryFail("registration_cell","acquisition cell no longer has this pending receipt");
        const expectedAssets=payload.receipt.objects.filter(a=>["DGT_MDT_50CM_GEOTIFF_V1","DGT_LAZ_14_V1"].includes(a.gdalProfile)).map(a=>`${a.sha256}:${a.byteSize}`).sort();
        const actualAssets=receipt.sources.flatMap(s=>s.source.assets.map(a=>`${a.sha256}:${a.byteSize}`)).sort();
        if(discoveryDigest([...new Set(expectedAssets)])!==discoveryDigest([...new Set(actualAssets)]))
          discoveryFail("registration_assets","registered LiDAR sources must account for every verified terrain acquisition object");
        const hashes=[];
        for(const source of receipt.sources) {
          if(source.modality!=="LIDAR"||source.territory!=="MAINLAND"||source.source.nativeCrs!=="EPSG:3763"||source.source.license!=="CC BY 4.0"||
            (source.source.format==='LAS_LAZ'?!source.source.pointCloud:source.source.resolutionMetres!==.5)||
            discoveryDigest(source.geography)!==discoveryDigest(payload.geography)||
            source.source.assets.some(a=>a.acquisitionObjectKey!==`sha256/${a.sha256.slice(0,2)}/${a.sha256}`||a.downloadUrl))
            discoveryFail("registration_metadata","native source metadata differs from the reviewed DGT acquisition policy");
          const allowed=new Set(payload.receipt.objects.filter(a=>["DGT_MDT_50CM_GEOTIFF_V1","DGT_LAZ_14_V1"].includes(a.gdalProfile)).map(a=>a.sha256));
          if(source.source.assets.some(a=>!allowed.has(a.sha256)))discoveryFail("registration_modality","source objects have the wrong verified GDAL profile");
          const registered=await this.register(source,null,c);hashes.push(registered.sourceManifestSha256);
          await c.query(`INSERT INTO rockdev.discovery_source_acquisitions(manifest_sha256,acquisition_job_id,cell_id,receipt_sha256)
            VALUES($1,$2,$3,$4)`,[registered.sourceManifestSha256,payload.receipt.jobId,payload.cellId,payload.receipt.receiptSha256]);
          await new NationalRawAssetsService(this.pool).register(registered.sourceManifestSha256,c);
        }
        await c.query(`UPDATE rockdev.national_acquisition_cells SET state='COMPLETED',source_manifest_sha256=$2,
          lease_id=NULL,lease_until=NULL,updated_at=clock_timestamp() WHERE id=$1 AND state='REGISTER'`,[payload.cellId,hashes[0]]);
      } else if(job.kind==="REFRESH_PRIORITIES") {
        const receipt=DiscoveryPriorityReceiptSchema.parse(request.receipt);
        const actual=(await c.query(`SELECT count(*)::int evaluated,(SELECT count(*)::int FROM rockdev.discovery_priority_grid) total
          FROM rockdev.discovery_priority_scores WHERE revision=$1`,[receipt.revision])).rows[0]!;
        if(!('revision' in job.payload)||job.payload.revision!==receipt.revision||actual.evaluated!==receipt.evaluated||actual.total!==receipt.total||
          (completed&&actual.evaluated!==actual.total))discoveryFail('priority_evaluation_binding','Evaluation receipt does not match its rule revision and measured progress');
        if(completed)await finishPriorityEvaluation(c,receipt.revision);
      } else if(job.kind==='PUBLISH_IMAGERY_OVERVIEW') {
        await publishImageryOverview(c,job.id,ImageryOverviewPayloadSchema.parse(job.payload),request.receipt);
      } else if(job.kind==="PUBLISH_MAP_LAYERS") {
        await publishMapProducts(c,job.id,MapPublicationPayloadSchema.parse(job.payload),request.receipt);
      } else if(job.kind==='EVALUATE'&&'scan' in job.payload){
        const issued=ScannerShadowEvaluationPayloadV1Schema.parse(job.payload),receipt=DiscoveryScanReceiptSchema.parse(request.receipt);
        validateDiscoveryScanReceipt(issued.scan,receipt);
        for(const artifact of [...receipt.artifacts,...(receipt.checkpoint?[receipt.checkpoint]:[])])await this.learning.artifacts.verify(artifact);
        if(receipt.pointMeasurement){
          const retained=JSON.parse(await readFile(await this.learning.artifacts.path(receipt.pointMeasurement.artifact),'utf8'));
          if(discoveryDigest(retained)!==discoveryDigest(receipt.pointMeasurement.evidence))discoveryFail('point_measurement_artifact','Shadow coverage differs from its retained artifact');
        }
        // Evaluation receipts retain predictions for held-out matching only.
        // They never create candidates, observed coverage or community labels.
      } else await this.learning.publish(c,job.kind,job.payload,request.receipt,receiptId);
      const checkpoint="checkpoint" in request.receipt?request.receipt.checkpoint:undefined;
      const noData=request.receipt.status==="NO_DATA";
      if(job.kind==='SCAN')await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      await c.query(`UPDATE rockdev.discovery_jobs SET state=$2,completed_at=CASE WHEN $2='COMPLETED' THEN clock_timestamp() END,
        finished_at=CASE WHEN $2 IN ('COMPLETED','NO_DATA') THEN clock_timestamp() END,
        checkpoint=$3,lease_id=NULL,lease_until=NULL,retry_after=clock_timestamp(),failure_code=$4 WHERE id=$1`,
        [job.id,noData?"NO_DATA":completed?"COMPLETED":"QUEUED",checkpoint?JSON.stringify(checkpoint):null,noData?"NO_VALID_SOURCE_PIXELS":null]);
      // Completed-cell selection becomes effective at this transition. Publish
      // its initial context in the same transaction, after it is selectable.
      if(job.kind==="SCAN"&&completed) {
        await refreshDiscoveryContexts(c,{limit:200});
      }
      if(job.kind==='SCAN'&&(completed||noData)) {
        const core=coalesceCore(job.payload as DiscoveryScanPayload);
        if(core)await refreshCellPriority(c,Math.floor(core[0]/512),Math.floor(core[1]/512));
      }
      if(job.kind==='PUBLISH_MAP_LAYERS'&&completed){
        const bounds=MapPublicationPayloadSchema.parse(job.payload).preparation.cell.bounds;
        await refreshCellPriority(c,Math.floor(bounds[0]/512),Math.floor(bounds[1]/512));
      }
      if(job.kind==="REGISTER_SOURCE")await queueManualDiscoveryScans(c);else await refreshManualDiscoveryCells(c);
      return {recorded:true,replayed:false,completed};
    });
  }

  private async publishRun(c:PoolClient,jobId:string,run:DiscoveryNativeRun,bounds:[number,number,number,number]) {
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
    const policy=await discoveryFeedbackPolicy(c);
    // Raw receipts retain every proposal; physical detections precede sparse search areas.
    for(const candidate of [...run.candidates].sort((a,b)=>Number(a.kind==='CLIFF_TO_APRON')-Number(b.kind==='CLIFF_TO_APRON')||b.score-a.score||a.stableKey.localeCompare(b.stableKey))) {
      const geo=JSON.stringify(candidate.footprint),point=JSON.stringify(candidate.location);
      const geometries=JSON.stringify([candidate.footprint,candidate.base,candidate.sourceFace].filter(Boolean));
      // The point owns a half-open cell. Every supplied face/base/footprint must
      // also be real bounded geometry inside that cell's acquired halo.
      const valid=(await c.query<{valid:boolean}>(`WITH position AS (
          SELECT ST_GeomFromGeoJSON($1) footprint,ST_GeomFromGeoJSON($2) p,
            ST_Transform(ST_GeomFromGeoJSON($2),$7::int) native_point),
        geometries AS (SELECT ST_GeomFromGeoJSON(value) g FROM jsonb_array_elements($8::jsonb))
        SELECT ST_X(native_point)>=$3 AND ST_X(native_point)<$5
          AND ST_Y(native_point)>=$4 AND ST_Y(native_point)<$6
          AND CASE WHEN ST_IsValid(footprint) THEN ST_Covers(footprint,p) ELSE false END
          AND NOT EXISTS(SELECT 1 FROM geometries WHERE NOT CASE
            WHEN ST_IsValid(g) AND NOT ST_IsEmpty(g) THEN
              ST_Area(g::geography)>0 AND ST_Area(g::geography)<=100000
              AND ST_Covers(ST_MakeEnvelope($3-$9,$4-$9,$5+$9,$6+$9,$7::int),ST_Transform(g,$7::int))
            ELSE false END) valid FROM position`,
        [geo,point,...bounds,Number(run.sourceEvidence.crs.slice(5)),geometries,HALO])).rows[0];
      if(!valid?.valid)discoveryFail("candidate_geometry","candidate geometry is invalid or outside its owned native cell");
      if(candidate.kind==='CLIFF_TO_APRON'&&!candidate.measurementStatus&&!await admitRockfallArea(c,candidate.location,jobId,policy))continue;
      // Intersection and shape agreement retain adjacent separate boulders. No radius-wide suppression.
      const match=await matchDiscoveryObject(c,{kind:candidate.kind,areaType:scannerAreaType(candidate),footprint:geo,location:point});
      const candidateId=discoveryUuid(`${jobId}:${run.modality}:${run.engine}:${candidate.stableKey}`),objectId=match?.id??discoveryUuid(`object:${candidateId}`);
      if(!match)await c.query(`INSERT INTO rockdev.discovery_objects(id,initial_kind,location,footprint) VALUES($1,$2,ST_GeomFromGeoJSON($3),ST_GeomFromGeoJSON($4))`,[objectId,candidate.kind,point,geo]);
      const {geology,exclusions}=await assessDiscoveryCandidate(c,{kind:candidate.kind,footprint:candidate.footprint,sourceFace:candidate.sourceFace,base:candidate.base,location:candidate.location});
      exclusions.push(...await polygonCandidateExclusions(c,candidate.sourceFace??candidate.footprint,run.sourceEvidence.crs));
      if(!candidate.measurementStatus&&candidate.reviewFlags.includes("OBJECT_EXTENT_UNRESOLVED"))exclusions.push("OBJECT_EXTENT_UNRESOLVED");
      const excluded=exclusions.length>0;
      const payload={...candidate,geology:geology.assessment,geologicalGate:geology.gate,exclusionReasons:exclusions};
      const score=Math.max(0,Math.min(1,candidate.score+geology.rankingAdjustment));
      await c.query(`INSERT INTO rockdev.discovery_candidates(id,object_id,job_id,stable_key,kind,modality,engine,source_id,source_sha256,
        location,footprint,score,payload,excluded) VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9,ST_GeomFromGeoJSON($10),ST_GeomFromGeoJSON($11),$12,$13,$14)`,
        [candidateId,objectId,jobId,candidate.stableKey,candidate.kind,run.modality,run.engine,run.sourceEvidence.sourceId,
          run.sourceEvidence.sourceSha256,point,geo,score,JSON.stringify(payload),excluded]);
    }
  }

  async scannerHistory(){
    return discoveryTransaction(this.pool,async client=>{
      await client.query('SET LOCAL statement_timeout=10000');
      const current=(await client.query<{id:string|null}>('SELECT rockdev.discovery_current_scanner_revision() id')).rows[0]!.id;
      const rows=(await client.query<{id:string;label:string;engine:string;first_seen_at:Date;candidates:number;superseded:number}>(`WITH scans AS MATERIALIZED (
        SELECT id,queued_at,completed_at,rockdev.discovery_evidence_generation(payload) generation,
          payload#>>'{terrain,source,sourceId}' source_id,payload#>>'{terrain,source,nativeCrs}' crs,payload#>'{terrain,cell,bounds}' cell
        FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='COMPLETED'
      ), newest AS (
        SELECT c.object_id,max(j.generation) generation FROM rockdev.discovery_candidates c JOIN scans j ON j.id=c.job_id GROUP BY c.object_id
      ), legacy AS (
        SELECT DISTINCT ON(source_id,crs,cell) id,source_id,crs,cell FROM scans WHERE generation=0
          ORDER BY source_id,crs,cell,queued_at DESC,completed_at DESC,id DESC
      ), counts AS (
        SELECT binding.revision_id,count(*)::int candidates,count(*) FILTER(WHERE coverage.state='REPLACED' OR removed.object_id IS NOT NULL
          OR newest.generation>j.generation OR (j.generation=0 AND legacy.id<>j.id))::int superseded
        FROM rockdev.discovery_candidates c JOIN rockdev.discovery_scan_revision_bindings binding ON binding.job_id=c.job_id
        JOIN scans j ON j.id=c.job_id JOIN newest ON newest.object_id=c.object_id
        LEFT JOIN legacy ON legacy.source_id=j.source_id AND legacy.crs=j.crs AND legacy.cell=j.cell
        LEFT JOIN rockdev.discovery_candidate_coverage coverage ON coverage.candidate_id=c.id
        LEFT JOIN rockdev.discovery_candidate_removals removed ON removed.object_id=c.object_id
        GROUP BY binding.revision_id)
        SELECT r.*,coalesce(c.candidates,0) candidates,coalesce(c.superseded,0) superseded
        FROM rockdev.discovery_scanner_revisions r LEFT JOIN counts c ON c.revision_id=r.id
        ORDER BY (r.id=$1) DESC,r.first_seen_at DESC,r.id LIMIT 200`,[current])).rows;
      return DiscoveryScannerHistorySchema.parse({currentRevision:current,revisions:rows.map(r=>({id:r.id,label:r.label,engine:r.engine,
        firstSeenAt:r.first_seen_at.toISOString(),current:r.id===current,candidates:r.candidates,superseded:r.superseded}))});
    });
  }
  async map(raw:unknown,signal?:AbortSignal,options:{footprints?:boolean}={}) {
    const q=DiscoveryMapQuerySchema.parse(raw);
    return budgetMapRead(this.pool,()=>discoveryTransaction(this.pool,async client=>{
    await client.query('SET LOCAL statement_timeout=8000');
    const active=(await client.query<{revision:string|null}>('SELECT rockdev.discovery_current_scanner_revision() revision')).rows[0]!.revision;
    if(q.currentRevision&&q.currentRevision!==active)discoveryFail('scanner_revision_changed','Scanner revision changed. Reload current candidates.');
    if(q.scannerRevisions){
      await client.query("SELECT set_config('rockdev.scanner_revisions',$1,true),set_config('rockdev.scanner_history','true',true)",[JSON.stringify(q.scannerRevisions)]);
    }
    else if(active){
      // Resolve the active policy once per camera transaction. Recomputing its
      // fingerprint for every scan binding dominated otherwise bounded pages.
      await client.query("SELECT set_config('rockdev.scanner_revisions',$1,true)",[JSON.stringify([active])]);
    }
    // Page immutable proposal identities before decoding large policy payloads.
    // A page can be empty after filtering; its cursor still advances over the
    // examined identities. Fusion always sees all evidence for each object.
    const batch=(await client.query<{id:string;object_id:string}>(`SELECT id,object_id FROM rockdev.discovery_candidates
      WHERE ${VISIBLE_MAP_CANDIDATES}
        AND location && ST_MakeEnvelope($1,$2,$3,$4,4326) AND ($5::uuid IS NULL OR id>$5)
        AND ($7::text IS NULL OR discovery_candidates.kind=$7)
      ORDER BY id LIMIT $6`,[q.west,q.south,q.east,q.north,q.cursor??null,q.limit+1,q.kind??null])).rows;
    const examined=batch.slice(0,q.limit),ids=examined.map(r=>r.id);
    const rows=ids.length?await client.query<{id:string;object_id:string;kind:string;location:unknown;footprint:unknown;score:number;presence:string|null;modalities:string[];geological_decision:string;payload:Record<string,unknown>}>(`
      SELECT c.id,c.object_id,c.kind,ST_AsGeoJSON(c.location)::jsonb location,c.score,c.presence,c.modalities,
        CASE WHEN $12 AND c.payload ? 'areaType' THEN (SELECT ST_AsGeoJSON(CASE WHEN ST_IsEmpty(simple) OR GeometryType(simple)<>'POLYGON' THEN c.footprint ELSE simple END,7)::jsonb
          FROM ST_SimplifyPreserveTopology(c.footprint,0.00001) simple) END footprint,
        c.payload||jsonb_build_object('consumptionOutcome',(SELECT outcome FROM rockdev.opportunity_outcomes WHERE object_id=c.object_id)) payload,c.geological_gate->>'decision' geological_decision FROM rockdev.discovery_effective_candidate_read($11::uuid[]) c
      WHERE c.location && ST_MakeEnvelope($1,$2,$3,$4,4326) AND c.score >= $5 AND ($6::text IS NULL OR c.kind=$6) AND ($7 OR NOT c.excluded)
        AND c.id=ANY($8::uuid[]) AND ($9::text IS NULL OR
          coalesce((SELECT outcome FROM rockdev.opportunity_outcomes WHERE object_id=c.object_id),'UNREVIEWED')=$9)
      ORDER BY c.id LIMIT $10`,[q.west,q.south,q.east,q.north,q.minimumScore,q.kind??null,q.includeExcluded,ids,q.status??null,q.limit,[...new Set(examined.map(r=>r.object_id))],options.footprints===true]):{rows:[]};
    const sourceLabels=new Map((await client.query<{key:string;label:string}>('SELECT key,label FROM rockdev.candidate_pipelines LIMIT 200')).rows.map(r=>[r.key,r.label]));
    const markers=mapMarkers(await mapRowsInImportCountries(rows.rows.slice(0,q.limit)),sourceLabels);
    return DiscoveryMapPageSchema.parse({schemaVersion:6,contract:"topomare.rockdev.discovery-map.v6",candidates:markers,
      nextCursor:batch.length>q.limit?ids.at(-1)!:null});
    }),signal);
  }
  /** Hydrate the summary's bounded set of object identities, never an arbitrary first page of the viewport. */
  async mapObjects(objectIds:readonly string[],includeExcluded:boolean,footprints:boolean,signal?:AbortSignal){
    const ids=[...new Set(objectIds)].slice(0,800);
    if(!ids.length)return [];
    return budgetMapRead(this.pool,()=>discoveryTransaction(this.pool,async client=>{
      await client.query('SET LOCAL statement_timeout=8000');
      const active=(await client.query<{revision:string|null}>('SELECT rockdev.discovery_current_scanner_revision() revision')).rows[0]!.revision;
      if(active)await client.query("SELECT set_config('rockdev.scanner_revisions',$1,true)",[JSON.stringify([active])]);
      const rows=await client.query<MapMarkerRow>(`WITH visible AS MATERIALIZED (
        SELECT id,object_id FROM rockdev.discovery_candidates WHERE object_id=ANY($1::uuid[]) AND ${VISIBLE_MAP_CANDIDATES}
      ) SELECT c.id,c.object_id,c.kind,ST_AsGeoJSON(c.location)::jsonb location,c.score,c.presence,c.modalities,
        CASE WHEN $3 AND c.payload ? 'areaType' THEN (SELECT ST_AsGeoJSON(CASE WHEN ST_IsEmpty(simple) OR GeometryType(simple)<>'POLYGON' THEN c.footprint ELSE simple END,7)::jsonb
          FROM ST_SimplifyPreserveTopology(c.footprint,0.00001) simple) END footprint,
        c.payload||jsonb_build_object('consumptionOutcome',(SELECT outcome FROM rockdev.opportunity_outcomes WHERE object_id=c.object_id)) payload,c.geological_gate->>'decision' geological_decision
        FROM rockdev.discovery_effective_candidate_read($1::uuid[]) c JOIN visible v ON v.id=c.id
        WHERE $2 OR NOT c.excluded ORDER BY c.id`,[ids,includeExcluded,footprints]);
      const labels=new Map((await client.query<{key:string;label:string}>('SELECT key,label FROM rockdev.candidate_pipelines LIMIT 200')).rows.map(r=>[r.key,r.label]));
      return DiscoveryMapPageSchema.parse({schemaVersion:6,contract:'topomare.rockdev.discovery-map.v6',candidates:mapMarkers(await mapRowsInImportCountries(rows.rows),labels),nextCursor:null}).candidates;
    }),signal);
  }
  async candidate(id:string,pointCloud=false):Promise<DiscoveryCandidate|undefined> {
    return discoveryTransaction(this.pool,async client=>{
    await client.query('SET LOCAL statement_timeout=8000');
    await client.query("SELECT set_config('rockdev.scanner_revisions',jsonb_build_array(revision_id)::text,true),set_config('rockdev.scanner_history','true',true),set_config('rockdev.scanner_candidate',$1::uuid::text,true) FROM rockdev.discovery_candidates c JOIN rockdev.discovery_scan_revision_bindings r ON r.job_id=c.job_id WHERE c.id=$1",[id]);
    const row=(await client.query<CandidateRow>(`SELECT c.*,coalesce(review.place_id,link.boulder_id,object.boulder_id) reviewed_place_id,coalesce(cliff_review.response_snapshot->'place'->>'lifecycle',container.lifecycle::text,boulder.standalone_lifecycle::text) place_lifecycle,ST_AsGeoJSON(c.location)::jsonb location,ST_AsGeoJSON(c.footprint)::jsonb footprint
      FROM rockdev.discovery_candidates requested CROSS JOIN LATERAL rockdev.discovery_effective_candidate_read(ARRAY[requested.object_id]) c
      LEFT JOIN rockdev.discovery_reviewed_objects review ON review.object_id=c.object_id
      LEFT JOIN rockdev.cliff_candidate_reviews cliff_review ON cliff_review.object_id=c.object_id
      LEFT JOIN rockdev.discovery_objects object ON object.id=c.object_id
      LEFT JOIN rockdev.discovery_boulder_links link ON link.object_id=c.object_id
      LEFT JOIN rockdev.development_place_containers container ON container.id=review.place_id
      LEFT JOIN rockdev.boulders boulder ON boulder.id=coalesce(review.place_id,link.boulder_id,object.boulder_id)
      LEFT JOIN rockdev.development_place_containers parent ON parent.id=boulder.parent_place_id
      WHERE requested.id=$1 AND c.id=requested.id`,[id])).rows[0];
    if(!row)return;
    const evidence=(await client.query<CandidateRow>(`SELECT * FROM rockdev.discovery_candidates WHERE object_id=$1 ORDER BY created_at DESC,id DESC LIMIT 100`,[row.object_id])).rows;
    // The winning row is one pipeline. Other current imports stay on the same object.
    const imports=(await client.query<{id:string;origin:unknown}>(`SELECT c.id,c.payload->'origin' origin
      FROM rockdev.discovery_import_evidence_read(ARRAY[$1::uuid]) c
      ORDER BY (c.pipeline='ESPELEO_PT') DESC,c.pipeline,c.id`,[row.object_id])).rows;
    const sources=candidateImportSources(imports);
    const areaFeedback=row.payload.areaType?(await client.query<{feedback:Record<string,number|string>|null}>('SELECT rockdev.discovery_area_feedback($1) feedback',[row.object_id])).rows[0]?.feedback??undefined:undefined;
    const rockfallFeedback=row.kind==='CLIFF_TO_APRON'&&areaFeedback?{radiusMetres:areaFeedback.radiusMetres,boulderCount:areaFeedback.boulderCount,scoreContribution:areaFeedback.scoreContribution}:undefined;
    const point=pointCloud&&row.engine==='POINT_CLOUD_V1'?(await client.query<{excerpt:unknown;omission:'CELL_BYTE_LIMIT'|'INSUFFICIENT_POINTS'|null}>(`SELECT
      (SELECT e FROM jsonb_array_elements(r.receipt->'pointExcerpts') e WHERE e->>'stableKey'=c.stable_key LIMIT 1) excerpt,
      (SELECT e->>'reason' FROM jsonb_array_elements(r.receipt->'omittedPointExcerpts') e WHERE e->>'stableKey'=c.stable_key LIMIT 1) omission
      FROM rockdev.discovery_candidates c JOIN rockdev.discovery_receipts r ON r.job_id=c.job_id
      WHERE c.id=$1 AND r.receipt->>'status'='COMPLETED' LIMIT 1`,[row.id])).rows[0]:undefined;
    return DiscoveryCandidateSchema.parse({candidateId:id,...(row.payload.detectionEvidence?{detectionEvidence:row.payload.detectionEvidence}:{}),scannerRevision:row.payload.scannerRevision,superseded:row.payload.superseded,...(row.payload.measurementStatus?{measurementStatus:row.payload.measurementStatus}:{}),...(pointCloud&&row.payload.pointEvidence?{pointEvidence:row.payload.pointEvidence}:{}),
      ...(row.payload.scanFreshness?{scanFreshness:row.payload.scanFreshness}:{}),
      ...(point?.excerpt?{pointExcerpt:point.excerpt}:{}),...(point?.omission?{pointExcerptOmission:point.omission}:{}),objectId:row.object_id,location:row.location,candidateKind:row.kind,...(rockfallFeedback?{rockfallFeedback}:{}),...(areaFeedback?{areaFeedback}:{}),
      status:(await client.query('SELECT outcome FROM rockdev.opportunity_outcomes WHERE object_id=$1',[row.object_id])).rows[0]?.outcome==='BUSTED'?'BUSTED':row.place_lifecycle??'UNREVIEWED',reviewedPlaceId:row.reviewed_place_id??null,
      score:row.score,modalities:row.modalities,
      geologicalDecision:(row.geological_gate as {decision:string}).decision,
      ...candidateProvenance(row.payload),
      footprint:row.footprint,base:row.payload.base??null,sourceFace:row.payload.sourceFace??null,metrics:row.payload.metrics??null,
      reasonCodes:row.payload.reasonCodes,reviewFlags:row.payload.reviewFlags,geology:row.geology,geologicalGate:row.geological_gate,
      excluded:row.excluded,exclusionReasons:row.exclusion_reasons,observationRevision:row.revision??0,createdAt:row.created_at.toISOString(),
      ...(sources.length?{sources}:{}),
      evidence:evidence.map(e=>({candidateId:e.id,jobId:e.job_id,modality:e.modality,pipeline:e.pipeline,engine:e.engine,sourceId:e.source_id,sourceSha256:e.source_sha256,score:e.score,createdAt:e.created_at.toISOString()}))});
    });
  }
  async pointExcerpt(id:string,sha:string){
    const candidate=await this.candidate(id,true),excerpt=candidate?.pointExcerpt;
    if(!candidate||!excerpt||excerpt.artifact.sha256!==sha)discoveryFail('point_excerpt_missing','This candidate has no matching retained point excerpt');
    const artifact=DiscoveryPointExcerptSchema.parse(excerpt).artifact;
    const path=await this.learning.artifacts.verify(artifact);
    const value=JSON.parse(gunzipSync(await readFile(path),{maxOutputLength:8*1024**2}).toString('utf8')) as unknown;
    return z.object({contract:z.literal('topomare.rockdev.point-cloud-excerpt.v1'),sourceSha256:z.string().regex(/^[a-f0-9]{64}$/u),
      stableKey:z.literal(excerpt!.stableKey),crs:z.string().max(30),origin:z.tuple([z.number().finite(),z.number().finite(),z.number().finite()]),
      scaleMetres:z.literal(.001),originalPoints:z.literal(excerpt!.originalPoints),retainedPoints:z.literal(excerpt!.retainedPoints),thinned:z.literal(excerpt!.thinned),
      points:z.array(z.tuple([z.number().int(),z.number().int(),z.number().int(),z.number().int(),z.number().int(),z.number().int()])).max(16000),
    }).strict().refine(v=>v.points.length===v.retainedPoints).parse(value);
  }
  /** The detector status is the same for every reader and costs a national read (17-26 s and ~1 GB per call on 11-20, one
   * per Rockdev page load). A status younger than a minute is shared; an older one, or none, waits for one shared refresh, so
   * nothing older than a minute is shown as current. Any Rockdev action that may change it (every successful detector POST,
   * discovery-routes) marks it stale, so the person who acted sees their change on the next load.
   * 11-21: past the minute, the national read runs again only when what it reads changed (STATUS_TOKEN_SQL, ~4 ms), and at
   * the latest every STATUS_MAX_AGE_MS. An unreadable token reads as before. */
  async status() {
    const cached=this.statusCache;
    if(cached&&Date.now()-cached.at<DISCOVERY_STATUS_FRESH_MS)return cached.value;
    if(cached&&cached.token!==undefined&&Date.now()-cached.readAt<STATUS_MAX_AGE_MS&&!this.statusRead){
      const generation=this.statusGeneration,token=await this.statusToken();
      // Still current: nothing it reads was written since. The status is confirmed as of now.
      if(token!==undefined&&token===cached.token&&generation===this.statusGeneration&&this.statusCache===cached){cached.at=Date.now();return cached.value;}
    }
    const generation=this.statusGeneration;
    const read:ReturnType<DiscoveryService['readStatus']>=this.statusRead??=(async()=>{
      // Taken before the read: a write landing during it changes the next token, so it is read again, never missed.
      const token=await this.statusToken(),value=await this.readStatus();
      // A read that began before a change is not kept as fresh after it.
      if(generation===this.statusGeneration){const at=Date.now();this.statusCache={at,readAt:at,token,value};}return value;
    })().finally(()=>{if(this.statusRead===read)this.statusRead=undefined;});
    return read;
  }
  /** The write counters of every table the status read depends on, and the active scanner revision; undefined if unreadable. */
  private async statusToken():Promise<string|undefined>{
    try{return (await this.pool.query<{token:string}>(STATUS_TOKEN_SQL,[STATUS_TABLE_FAMILIES,STATUS_EXTRA_TABLES])).rows[0]?.token;}catch{return undefined;}
  }
  /** When the shared status was read: the header the detector panel can show ("as of"). */
  statusObservedAt(){return this.statusCache?new Date(this.statusCache.at).toISOString():undefined;}
  markStatusStale(){this.statusGeneration++;this.statusCache=undefined;this.statusRead=undefined;}
  private async readStatus() {
    const [counts,sources,geology,learning]=await Promise.all([
      // Admission now removes invalid rockfall proposals before storage. Status
      // needs base eligibility counts, not per-search-area feedback scoring.
      this.pool.query(`WITH candidates AS MATERIALIZED (SELECT excluded FROM rockdev.discovery_candidate_base_read(NULL) candidate WHERE NOT EXISTS(SELECT 1 FROM rockdev.opportunity_outcomes consumed WHERE consumed.object_id=candidate.object_id AND consumed.outcome IS NOT NULL) AND NOT EXISTS(SELECT 1 FROM rockdev.discovery_reviewed_objects review WHERE review.object_id=candidate.object_id)) SELECT count(*) FILTER(WHERE state IN ('QUEUED','RUNNING'))::int queued,count(*) FILTER(WHERE state='COMPLETED')::int completed,
        count(*) FILTER(WHERE failure_code IS NOT NULL AND state IN ('QUEUED','RUNNING'))::int failed,
        (SELECT count(*)::int FROM candidates WHERE NOT excluded) "candidateCount",
        (SELECT count(*)::int FROM candidates WHERE excluded) "excludedCount" FROM rockdev.discovery_jobs j WHERE rockdev.discovery_scanner_job_active(j)`),
      this.pool.query(`SELECT source_id "sourceId",modality,territory,(manifest->>'resolutionMetres')::float "resolutionMetres",created_at "createdAt"
        FROM rockdev.discovery_sources WHERE modality='LIDAR' ORDER BY created_at DESC LIMIT 1000`),
      this.pool.query(`SELECT count(DISTINCT s.snapshot_id)::int sources,count(u.unit_id)::int units FROM rockdev.geology_snapshots s
        LEFT JOIN rockdev.geology_units u USING(snapshot_id) WHERE s.active`),this.learning.status(),
    ]);
    return {schemaVersion:5,contract:"topomare.rockdev.discovery-status.v5",kinds:["BOULDER","CLIFF_TO_APRON"],
      ...counts.rows[0],sources:sources.rows.map(r=>({...r,createdAt:r.createdAt.toISOString()})),geology:{...geology.rows[0],policy:"UNSUITABLE_ONLY_VETO"},learning};
  }
}

export const DISCOVERY_STATUS_FRESH_MS=60_000,STATUS_MAX_AGE_MS=30*60_000;
/** The tables the detector status depends on (11-21): every discovery family, and the seven outside them that its function
 * chain reads. test/discovery-status-token.integration.test.ts derives the status read's dependency closure from the database
 * (function bodies and view rules) and fails if a table it reaches is not covered here. Covering more only re-reads sooner.
 * climbing_cache_state is the replica's heartbeat row (written every few seconds); the read depends only on whether the
 * replica is configured and ready (core_learning_ready(): ready and refreshed within 60 s), so the token carries those
 * values instead of its write counter. */
export const STATUS_TABLE_FAMILIES='^(discovery_|candidate_|opportunity_|geology_|national_|scanning_)';
export const STATUS_EXTRA_TABLES=['boulders','catalog_source_observation_withdrawals','cliff_candidate_reviews','climbing_cache',
  'development_place_containers','product_place_quarantine','scanner_detector_activations'] as const;
export const STATUS_STATE_TABLES=['climbing_cache_state'] as const;
export const STATUS_TOKEN_SQL=`SELECT coalesce((SELECT sum(n_tup_ins+n_tup_upd+n_tup_del) FROM pg_stat_user_tables
  WHERE schemaname='rockdev' AND (relname ~ $1 OR relname=ANY($2::text[]))),0)::text||':'||coalesce(rockdev.discovery_current_scanner_revision(),'')
  ||':'||coalesce((SELECT configured::text FROM rockdev.climbing_cache_state WHERE singleton),'')||':'||coalesce(rockdev.core_learning_ready()::text,'') token`;
function coalesceCore(payload:DiscoveryScanPayload){return (payload.terrain??payload.imagery)?.cell.bounds;}

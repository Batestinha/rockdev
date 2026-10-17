import {z} from 'zod';
import {SCANNER_DETECTORS,SCANNER_MODULAR_POLICY,ScannerDetectorIdSchema,ScannerDetectorStatusV1Schema,
  ScannerBenchmarkManifestV1Schema,ScannerShadowEvaluationPayloadV1Schema,ScannerQualificationV1Schema,
  ScannerDetectorSelectionV1Schema,DiscoveryScanPayloadSchema,DiscoveryScanReceiptSchema,UuidSchema,Sha256Schema,
  type DiscoveryScanPayload,type ScannerBenchmarkManifestV1} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import {discoveryDigest,discoveryFail,discoveryTransaction,discoveryUuid,type DiscoveryDatabase} from './discovery-support.js';
import {NationalRawAssetsService} from './national-raw-assets-service.js';

export function qualificationReasons(q:{positiveExamples:number;negativeExamples:number;geographicGroups:number;separationMetres:number;
  precision:number;recall:number;maximumPeakRssMiB:number;maximumWindowSeconds:number;independentFieldEvidence:boolean;fullyReviewedCoverage:boolean}){
  const reasons:string[]=[];
  if(q.positiveExamples<100)reasons.push('NEEDS_100_REVIEWED_POSITIVES');
  if(q.negativeExamples<50)reasons.push('NEEDS_50_REVIEWED_NEGATIVES');
  if(q.geographicGroups<5)reasons.push('NEEDS_5_GEOGRAPHIC_GROUPS');
  if(q.separationMetres<1000)reasons.push('GEOGRAPHIC_SEPARATION_BELOW_1000_METRES');
  if(q.precision<.9)reasons.push('PRECISION_BELOW_90_PERCENT');
  if(q.recall<.8)reasons.push('RECALL_BELOW_80_PERCENT');
  if(q.maximumPeakRssMiB>1280||q.maximumPeakRssMiB<=0)reasons.push('MEMORY_BUDGET_NOT_MET');
  if(q.maximumWindowSeconds>90||q.maximumWindowSeconds<=0)reasons.push('WINDOW_TIME_BUDGET_NOT_MET');
  if(!q.independentFieldEvidence)reasons.push('INDEPENDENT_FIELD_EVIDENCE_REQUIRED');
  if(!q.fullyReviewedCoverage)reasons.push('FULLY_REVIEWED_COVERAGE_REQUIRED');
  return reasons;
}
export async function activeDetectorSelection(db:DiscoveryDatabase){
  const rows=(await db.query(`SELECT a.detector,a.qualification_sha256,q.algorithm_sha256 FROM rockdev.current_scanner_detector_activations a
    JOIN rockdev.scanner_detector_qualifications q ON q.receipt_sha256=a.qualification_sha256 WHERE a.enabled ORDER BY a.detector`)).rows;
  if(!rows.length)return undefined;
  if(new Set(rows.map(r=>r.algorithm_sha256)).size!==1)discoveryFail('detector_revision_mismatch','Active detectors must share the retained native implementation');
  return ScannerDetectorSelectionV1Schema.parse({policy:SCANNER_MODULAR_POLICY,shadow:false,algorithmSha256:rows[0].algorithm_sha256,
    qualification:Object.fromEntries(rows.map(r=>[r.detector,r.qualification_sha256]))});
}
export async function assertDetectorQualifications(db:DiscoveryDatabase,payload:DiscoveryScanPayload){
  const selection=payload.detectors;if(!selection)return;
  if(selection.shadow)discoveryFail('shadow_publication_forbidden','Shadow results are never discovery results');
  const configurationSha=detectorConfigurationSha(payload);
  for(const [detector,hash] of Object.entries(selection.qualification)){
    const row=(await db.query(`SELECT q.receipt FROM rockdev.scanner_detector_qualifications q
      JOIN rockdev.current_scanner_detector_activations a ON a.detector=q.detector AND a.qualification_sha256=q.receipt_sha256 AND a.enabled
      WHERE q.receipt_sha256=$1 AND q.detector=$2 AND q.algorithm_sha256=$3`,[hash,detector,selection.algorithmSha256])).rows[0];
    if(!row)discoveryFail('detector_unqualified','Retain passing independent field qualification for this detector');
    const receipt=ScannerQualificationV1Schema.parse(row.receipt);
    if(!receipt.passed||qualificationReasons(receipt).length||receipt.configurationSha256!==configurationSha)
      discoveryFail('detector_unqualified','Detector configuration differs from its field qualification');
  }
}
export function detectorConfigurationSha(payload:DiscoveryScanPayload){
  return discoveryDigest({policy:SCANNER_MODULAR_POLICY,maximumCandidates:Number(payload.configuration.maximumCandidates??1000)});
}

export class ScannerDetectorService {
  constructor(private readonly pool:DatabasePool){}
  async status(){
    const rows=(await this.pool.query(`SELECT d.detector,coalesce(a.enabled,false) enabled,q.receipt_sha256 qualification_sha256,q.receipt
      FROM unnest($1::text[]) d(detector) LEFT JOIN rockdev.current_scanner_detector_activations a USING(detector)
      LEFT JOIN LATERAL(SELECT receipt_sha256,receipt FROM rockdev.scanner_detector_qualifications
        WHERE detector=d.detector ORDER BY (a.enabled AND receipt_sha256=a.qualification_sha256) DESC NULLS LAST,accepted_at DESC,receipt_sha256 LIMIT 1) q ON true`,[SCANNER_DETECTORS])).rows;
    return ScannerDetectorStatusV1Schema.parse({schemaVersion:1,contract:'rockdev.scanner-detector-status.v1',policy:SCANNER_MODULAR_POLICY,
      detectors:SCANNER_DETECTORS.map(id=>{const r=rows.find(r=>r.detector===id);return {id,enabled:r?.enabled??false,
        qualificationSha256:r?.qualification_sha256??null,qualification:r?.receipt??null};})});
  }
  async benchmark(actor:string,raw:unknown){
    const manifest=ScannerBenchmarkManifestV1Schema.parse(raw),sha=discoveryDigest(manifest);
    return discoveryTransaction(this.pool,async c=>{
      const geometry=(await c.query(`WITH cases AS(SELECT ordinality id,value,ST_GeomFromGeoJSON(value->'coverage') g
        FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY WHERE value->>'fullyReviewedCoverage'='true')
        SELECT EXISTS(SELECT 1 FROM cases WHERE NOT ST_IsValid(g) OR ST_IsEmpty(g))
          OR EXISTS(SELECT 1 FROM cases a JOIN cases b ON a.id<b.id AND ST_Intersects(a.g,b.g)
            WHERE ST_Area(ST_Intersection(a.g,b.g)::geography)>0)
          OR EXISTS(SELECT 1 FROM cases CROSS JOIN LATERAL jsonb_array_elements(value->'observations') o
            WHERE NOT ST_IsValid(ST_GeomFromGeoJSON(o->'geometry')) OR NOT ST_Covers(g,ST_GeomFromGeoJSON(o->'geometry'))) invalid`,
        [JSON.stringify(manifest.cases)])).rows[0];
      if(geometry?.invalid)discoveryFail('benchmark_geometry_invalid','Reviewed cases must be valid, non-overlapping and contain their field observations');
      await c.query(`INSERT INTO rockdev.scanner_field_benchmarks(id,manifest_sha256,manifest,recorded_by)
        VALUES($1,$2,$3,$4) ON CONFLICT(id) DO NOTHING`,[manifest.id,sha,JSON.stringify(manifest),actor]);
      const saved=(await c.query('SELECT manifest_sha256 FROM rockdev.scanner_field_benchmarks WHERE id=$1',[manifest.id])).rows[0];
      if(saved.manifest_sha256!==sha)discoveryFail('benchmark_revision_conflict','Field benchmarks are immutable; retain a new version');
      await this.audit(c,actor,'benchmark.retained',manifest.id,{sha256:sha,cases:manifest.cases.length});
      return {benchmarkId:manifest.id,sha256:sha,cases:manifest.cases.length,fullyReviewedCases:manifest.cases.filter(v=>v.fullyReviewedCoverage).length};
    });
  }
  async evaluate(actor:string,raw:unknown){
    const q=z.object({benchmarkId:UuidSchema,caseId:z.string().min(1).max(240),sourceJobId:UuidSchema,
      algorithmSha256:Sha256Schema,detectors:z.array(ScannerDetectorIdSchema).min(1).max(6)}).strict().parse(raw);
    return discoveryTransaction(this.pool,async c=>{
      const benchmark=await this.loadBenchmark(c,q.benchmarkId),item=benchmark.manifest.cases.find(v=>v.id===q.caseId);
      if(!item)discoveryFail('benchmark_case_missing','This field case is not in the retained benchmark');
      const source=(await c.query("SELECT payload,territory FROM rockdev.discovery_jobs WHERE id=$1 AND kind='SCAN'",[q.sourceJobId])).rows[0];
      if(!source)discoveryFail('source_scan_missing','Choose an existing source-bound native scan');
      const previous=DiscoveryScanPayloadSchema.parse(source.payload);
      if(previous.terrain?.source.format!=='LAS_LAZ')discoveryFail('native_source_required','Detector qualification uses the original native point cloud');
      const scan=DiscoveryScanPayloadSchema.parse({...previous,models:{},detectors:{policy:SCANNER_MODULAR_POLICY,shadow:true,algorithmSha256:q.algorithmSha256,
        qualification:Object.fromEntries(q.detectors.map(d=>[d,'0'.repeat(64)]))},
        configuration:{...previous.configuration,engine:'POINT_CLOUD_V1',pointPolicy:SCANNER_MODULAR_POLICY}});
      if(item.coverage){
        const p=scan.terrain!,inside=(await c.query(`SELECT ST_Covers(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,$5),4326),ST_GeomFromGeoJSON($6)) valid`,
          [...p.cell.bounds,Number(p.source.nativeCrs.slice(5)),JSON.stringify(item.coverage)])).rows[0].valid;
        if(!inside)discoveryFail('benchmark_source_extent','The reviewed case must fit inside this scan cell');
      }
      const payload=ScannerShadowEvaluationPayloadV1Schema.parse({schemaVersion:1,contract:'rockdev.scanner-shadow-evaluation.v1',benchmarkId:q.benchmarkId,caseId:q.caseId,scan});
      const sha=discoveryDigest({kind:'EVALUATE',payload}),id=discoveryUuid(sha);
      await c.query(`INSERT INTO rockdev.discovery_jobs(id,job_key,kind,payload,work_sha256,territory,priority)
        VALUES($1,$2,'EVALUATE',$3,$2,$4,100) ON CONFLICT(job_key) DO NOTHING`,[id,sha,JSON.stringify(payload),source.territory]);
      await new NationalRawAssetsService(this.pool).prepareScan(id,scan.terrain!.source.assets.filter(a=>a.acquisitionObjectKey).map(a=>a.sha256),c);
      await this.audit(c,actor,'evaluation.queued',id,{benchmarkId:q.benchmarkId,caseId:q.caseId,detectors:q.detectors,algorithmSha256:q.algorithmSha256});
      return {jobId:id,workSha256:sha,shadow:true};
    });
  }
  async qualify(actor:string,raw:unknown){
    const q=z.object({benchmarkId:UuidSchema,detector:ScannerDetectorIdSchema,jobIds:z.array(UuidSchema).min(1).max(500)}).strict().parse(raw);
    return discoveryTransaction(this.pool,async c=>{
      await c.query("SET LOCAL statement_timeout='30s'");
      const benchmark=await this.loadBenchmark(c,q.benchmarkId);
      const jobs=(await c.query(`SELECT j.id,j.payload,r.receipt FROM rockdev.discovery_jobs j
        JOIN LATERAL(SELECT receipt FROM rockdev.discovery_receipts WHERE job_id=j.id AND completed ORDER BY created_at DESC,id DESC LIMIT 1) r ON true
        WHERE j.id=ANY($1::uuid[]) AND j.kind='EVALUATE' AND j.state='COMPLETED'`,[q.jobIds])).rows;
      if(jobs.length!==new Set(q.jobIds).size)discoveryFail('evaluation_incomplete','Every selected evaluation must have a completed native receipt');
      const evaluated=new Map<string,{scan:DiscoveryScanPayload;receipt:ReturnType<typeof DiscoveryScanReceiptSchema.parse>}>();
      for(const job of jobs){const p=ScannerShadowEvaluationPayloadV1Schema.parse(job.payload);
        if(p.benchmarkId!==q.benchmarkId||!p.scan.detectors?.qualification[q.detector]||evaluated.has(p.caseId))
          discoveryFail('evaluation_benchmark_binding','Retain exactly one matching detector evaluation per case');
        evaluated.set(p.caseId,{scan:p.scan,receipt:DiscoveryScanReceiptSchema.parse(job.receipt)});
      }
      const held=benchmark.manifest.cases.filter(v=>['VALIDATION','TEST'].includes(v.partition)&&v.reviewedDetectors.includes(q.detector));
      let tp=0,fp=0,fn=0,positiveExamples=0,negativeExamples=0,maxRss=0,maxSeconds=0,independent=true,fullyReviewed=held.length>0;
      const reasons:string[]=[],algorithms=new Set<string>(),configurations=new Set<string>(),groups=new Set<string>();
      const partitions={VALIDATION:{tp:0,fp:0,fn:0},TEST:{tp:0,fp:0,fn:0}};
      for(const item of held){
        const result=evaluated.get(item.id);
        if(!result||!item.fullyReviewedCoverage||!item.coverage){fullyReviewed=false;continue;}
        algorithms.add(result.scan.detectors!.algorithmSha256);configurations.add(detectorConfigurationSha(result.scan));groups.add(item.spatialGroup);
        maxRss=Math.max(maxRss,result.receipt.resources.peakRssMiB);
        maxSeconds=Math.max(maxSeconds,...result.receipt.runs.map(r=>Number(r.statistics.maximumWindowSeconds??0)));
        const observed=item.observations.filter(v=>v.detectors.includes(q.detector));
        if(observed.some(v=>v.provenance.scannerDerived||v.provenance.origin!=='FIELD'||!v.geometry))independent=false;
        const positives=observed.filter(v=>v.presence),negatives=observed.filter(v=>!v.presence);
        positiveExamples+=positives.length;negativeExamples+=negatives.length||(positives.length===0?1:0);
        const predictions=result.receipt.runs.flatMap(r=>r.candidates).filter(v=>v.detectionEvidence?.detectors.includes(q.detector));
        const matrices=(await c.query(`WITH predictions AS(SELECT (ordinality-1)::int idx,ST_GeomFromGeoJSON(value->'footprint') g,
          ST_GeomFromGeoJSON(value->'location') p FROM jsonb_array_elements($1::jsonb) WITH ORDINALITY),truth AS(
          SELECT (ordinality-1)::int idx,ST_GeomFromGeoJSON(value->'geometry') g FROM jsonb_array_elements($2::jsonb) WITH ORDINALITY)
          SELECT p.idx predicted,t.idx actual,ST_Area(ST_Intersection(p.g,t.g)::geography)/nullif(ST_Area(ST_Union(p.g,t.g)::geography),0) iou
          FROM predictions p CROSS JOIN truth t WHERE ST_Covers(ST_GeomFromGeoJSON($3),p.p) AND p.g&&t.g
          ORDER BY iou DESC,p.idx,t.idx`,[JSON.stringify(predictions),JSON.stringify(positives),JSON.stringify(item.coverage)])).rows;
        const usedPred=new Set<number>(),usedTruth=new Set<number>();
        for(const m of matrices)if(Number(m.iou)>=.5&&!usedPred.has(m.predicted)&&!usedTruth.has(m.actual)){usedPred.add(m.predicted);usedTruth.add(m.actual);}
        const within=Number((await c.query(`SELECT count(*)::int n FROM jsonb_array_elements($1::jsonb) p
          WHERE ST_Covers(ST_GeomFromGeoJSON($2),ST_GeomFromGeoJSON(p->'location'))`,[JSON.stringify(predictions),JSON.stringify(item.coverage)])).rows[0].n);
        tp+=usedPred.size;fp+=within-usedPred.size;fn+=positives.length-usedTruth.size;
        const counts=partitions[item.partition as keyof typeof partitions];
        counts.tp+=usedPred.size;counts.fp+=within-usedPred.size;counts.fn+=positives.length-usedTruth.size;
      }
      const covered=benchmark.manifest.cases.filter(v=>v.partition!=='BUFFER'&&v.coverage);
      const separation=covered.length>1?Number((await c.query(`WITH cases AS(SELECT value->>'spatialGroup' g,value->>'partition' p,
        ST_GeomFromGeoJSON(value->'coverage') shape FROM jsonb_array_elements($1::jsonb))
        SELECT coalesce(min(ST_Distance(a.shape::geography,b.shape::geography)),0) metres FROM cases a JOIN cases b ON a.g<b.g
        WHERE a.g<>b.g`,[JSON.stringify(covered)])).rows[0].metres):0;
      if(benchmark.manifest.cases.some(v=>v.partition==='TRAIN'&&!v.coverage))reasons.push('TRAIN_GEOGRAPHY_REQUIRED');
      if(!held.some(v=>v.partition==='VALIDATION')||!held.some(v=>v.partition==='TEST'))reasons.push('BOTH_HELD_OUT_PARTITIONS_REQUIRED');
      for(const [partition,n] of Object.entries(partitions)){
        if(!n.tp||n.tp/(n.tp+n.fp)<.9)reasons.push(`${partition}_PRECISION_BELOW_90_PERCENT`);
        if(!n.tp||n.tp/(n.tp+n.fn)<.8)reasons.push(`${partition}_RECALL_BELOW_80_PERCENT`);
      }
      if(algorithms.size!==1||configurations.size!==1)reasons.push('ONE_RETAINED_IMPLEMENTATION_AND_CONFIGURATION_REQUIRED');
      const values={positiveExamples,negativeExamples,geographicGroups:groups.size,separationMetres:separation,precision:tp+fp?tp/(tp+fp):0,
        recall:tp+fn?tp/(tp+fn):0,maximumPeakRssMiB:maxRss,maximumWindowSeconds:maxSeconds,independentFieldEvidence:independent,fullyReviewedCoverage:fullyReviewed};
      reasons.push(...qualificationReasons(values));
      const receipt=ScannerQualificationV1Schema.parse({schemaVersion:1,contract:'rockdev.scanner-qualification.v1',detector:q.detector,policy:SCANNER_MODULAR_POLICY,
        algorithmSha256:[...algorithms][0]??'0'.repeat(64),configurationSha256:[...configurations][0]??'0'.repeat(64),benchmarkSha256:benchmark.sha,
        reviewedBy:actor,reviewedAt:new Date().toISOString(),qualificationUnit:['COMPLEX_CLUSTERS','ROCKFALL_RECEIVING','WEATHERED_BEDROCK'].includes(q.detector)?'AREA':'FEATURE',
        partitionMetrics:Object.fromEntries(Object.entries(partitions).map(([key,n])=>[key,{truePositives:n.tp,falsePositives:n.fp,falseNegatives:n.fn}])),
        ...values,maximumPeakRssMiB:Math.max(maxRss,.001),maximumWindowSeconds:Math.max(maxSeconds,.001),passed:reasons.length===0,reasons:[...new Set(reasons)]});
      const sha=discoveryDigest(receipt);
      await c.query(`INSERT INTO rockdev.scanner_detector_qualifications(receipt_sha256,detector,algorithm_sha256,benchmark_sha256,receipt,source_job_ids,accepted_by)
        VALUES($1,$2,$3,$4,$5,$6,$7) ON CONFLICT DO NOTHING`,[sha,q.detector,receipt.algorithmSha256,benchmark.sha,JSON.stringify(receipt),q.jobIds,actor]);
      await this.audit(c,actor,'qualification.retained',sha,{detector:q.detector,passed:receipt.passed,benchmarkSha256:benchmark.sha,jobIds:q.jobIds});
      return {sha256:sha,receipt};
    });
  }
  async activate(actor:string,raw:unknown){
    const q=z.object({detector:ScannerDetectorIdSchema,enabled:z.boolean(),qualificationSha256:Sha256Schema.nullable(),reason:z.string().trim().min(1).max(2000)}).strict().parse(raw);
    await discoveryTransaction(this.pool,async c=>{
      await c.query('SELECT singleton FROM rockdev.scanning_control FOR UPDATE');
      if((await c.query("SELECT 1 FROM rockdev.discovery_jobs WHERE kind='SCAN' AND state='RUNNING' LIMIT 1")).rowCount)
        discoveryFail('worker_boundary_required','Wait for running native scan leases before changing the active detector set');
      if(q.enabled){
        const row=(await c.query('SELECT receipt FROM rockdev.scanner_detector_qualifications WHERE receipt_sha256=$1 AND detector=$2',[q.qualificationSha256,q.detector])).rows[0];
        if(!row)discoveryFail('detector_unqualified','This detector has no retained field qualification');
        const proof=ScannerQualificationV1Schema.parse(row.receipt);
        if(!proof.passed||qualificationReasons(proof).length)discoveryFail('detector_unqualified','Review the unresolved field qualification criteria');
        const other=(await c.query(`SELECT q.algorithm_sha256 FROM rockdev.current_scanner_detector_activations a
          JOIN rockdev.scanner_detector_qualifications q ON q.receipt_sha256=a.qualification_sha256
          WHERE a.enabled AND a.detector<>$1`,[q.detector])).rows;
        if(other.some(r=>r.algorithm_sha256!==proof.algorithmSha256))discoveryFail('detector_revision_mismatch','Qualify the same retained native implementation before combining detectors');
      }
      await c.query('INSERT INTO rockdev.scanner_detector_activations(detector,enabled,qualification_sha256,actor_user_id,reason) VALUES($1,$2,$3,$4,$5)',
        [q.detector,q.enabled,q.qualificationSha256,actor,q.reason]);
      await this.audit(c,actor,'detector.activation_changed',q.detector,q);
    });
    return this.status();
  }
  private async loadBenchmark(c:PoolClient,id:string):Promise<{manifest:ScannerBenchmarkManifestV1;sha:string}>{
    const row=(await c.query('SELECT manifest,manifest_sha256 FROM rockdev.scanner_field_benchmarks WHERE id=$1',[id])).rows[0];
    if(!row)discoveryFail('benchmark_missing','Retain the reviewed benchmark first');
    return {manifest:ScannerBenchmarkManifestV1Schema.parse(row.manifest),sha:row.manifest_sha256};
  }
  private audit(c:PoolClient,actor:string,action:string,id:string,detail:unknown){return c.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
    VALUES($1,$2,'scanner.detector',$3,$4)`,[actor,`scanner.${action}`,id,JSON.stringify(detail)]);}
}

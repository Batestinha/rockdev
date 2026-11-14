import {SCANNER_MODULAR_POLICY,attachedBoulderConfiguration,currentDiscoveryKind} from '@topomare/rockdev-contracts';
import type { DiscoveryScanPayload, DiscoveryScanReceiptSchema } from "@topomare/rockdev-contracts";
import type { z } from "zod";
import { discoveryFail } from "./discovery-support.js";
import { discoverySceneMetricBounds } from "./discovery-scene-geometry.js";
import { discoveryApronPolicy, discoveryPointPolicy, discoveryScanConfiguration } from "./discovery-scan-policy.js";

type Receipt=z.infer<typeof DiscoveryScanReceiptSchema>;
/** Publication must account for every independently requested detector. A
 * resumable receipt may contain a subset, but cannot substitute another source,
 * model, spatial window or bootstrap policy. */
export function validateDiscoveryScanReceipt(payload:DiscoveryScanPayload,receipt:Receipt) {
  if(payload.configuration.engine==='POINT_CLOUD_V1')return validatePointReceipt(payload,receipt);
  if(receipt.pointMeasurement||receipt.pointExcerpts||receipt.omittedPointExcerpts)discoveryFail('scan_engine_binding','Point evidence requires an issued point-cloud scan');
  if(!payload.terrain||payload.imagery||payload.models?.visual||receipt.runs.some(run=>run.modality!=="LIDAR"||Boolean(run.surfaceHypotheses?.length))||receipt.noData?.some(item=>item.evidence.modality!=="LIDAR")||receipt.scenes?.some(item=>item.scene.modality!=="LIDAR"))
    discoveryFail("scanner_retired","Only LiDAR scan receipts can be published");
  for(const {evidence,artifact} of receipt.measurements??[]){
    const p=payload.terrain!;
    if(evidence.sourceId!==p.source.sourceId||evidence.sourceSha256!==p.sourceManifestSha256||evidence.crs!==p.source.nativeCrs||
      evidence.resolutionMetres!==p.source.resolutionMetres||evidence.coreBounds.some((v,i)=>v!==p.cell.bounds[i])||
      evidence.totalCorePixels!==Math.round(512/p.source.resolutionMetres)**2||
      artifact.mediaType!=='application/json'||artifact.byteSize>65536||
      !receipt.artifacts.some(a=>a.sha256===artifact.sha256&&a.key===artifact.key&&a.byteSize===artifact.byteSize)||
      !receipt.artifacts.some(a=>a.mediaType==='image/tiff'&&a.sha256===evidence.rasterSha256))
      discoveryFail('scan_measurement_binding','Scan measurements differ from the issued native cell or retained artifact');
    if(p.scanPolicyMask&&evidence.policyCoverage?.maskSha256!==p.scanPolicyMask.sha256)
      discoveryFail('scan_measurement_policy_binding','Scan measurements differ from the issued policy mask');
  }
  const expected=new Set<string>();
  if(payload.terrain){expected.add("GEOMETRY");if(payload.models?.lidar)expected.add("TERRAIN_FCN");}
  const emptyModalities=new Set<string>();
  for(const {evidence,artifact} of receipt.noData??[]) {
    const preparation=payload.terrain;
    if(!preparation||emptyModalities.has(evidence.modality)||evidence.sourceId!==preparation.source.sourceId||
      evidence.sourceSha256!==preparation.sourceManifestSha256||evidence.crs!==preparation.source.nativeCrs||
      evidence.resolutionMetres!==preparation.source.resolutionMetres||
      evidence.coreBounds.some((v,i)=>v!==preparation.cell.bounds[i]))
      discoveryFail("scan_empty_source_binding","empty-cell evidence differs from its requested source or cell");
    if(preparation.scanPolicyMask && (evidence.policyCoverage?.maskSha256!==preparation.scanPolicyMask.sha256 || evidence.policyCoverage.eligibleValidCorePixels!==0))
      discoveryFail('scan_empty_policy_binding','Empty evidence does not attest the issued policy mask');
    const [w,s,e,n]=preparation.cell.bounds,h=preparation.cell.haloMetres;
    const assets=preparation.source.assets.filter(a=>a.metricBounds[0]<e+h&&a.metricBounds[2]>w-h&&a.metricBounds[1]<n+h&&a.metricBounds[3]>s-h).map(a=>a.sha256).sort();
    if(JSON.stringify(assets)!==JSON.stringify([...evidence.sourceSha256s].sort())||artifact.mediaType!=="application/json"||
      !receipt.artifacts.some(a=>a.key===artifact.key&&a.sha256===artifact.sha256&&a.byteSize===artifact.byteSize&&a.mediaType===artifact.mediaType))
      discoveryFail("scan_empty_artifact_binding","empty-cell evidence must retain all selected source identities and its artifact");
    emptyModalities.add(evidence.modality);
    expected.delete("GEOMETRY");expected.delete("TERRAIN_FCN");
  }
  const received=new Set<string>();
  for(const run of receipt.runs) {
    if(!expected.has(run.engine)||received.has(run.engine))discoveryFail("scan_engine_binding","receipt has an unexpected or repeated detector engine");
    received.add(run.engine);
    const preparation=payload.terrain;
    const model=payload.models?.lidar;
    const evidence=run.sourceEvidence;
    if(!preparation||run.modality!=="LIDAR"||evidence.sourceId!==preparation.source.sourceId||
      evidence.sourceSha256!==preparation.sourceManifestSha256||evidence.crs!==preparation.source.nativeCrs||
      Math.abs(evidence.resolutionMetres-preparation.source.resolutionMetres)>1e-8||!evidence.coreBounds||
      evidence.coreBounds.some((value,index)=>Math.abs(value-preparation.cell.bounds[index]!)>1e-6))
      discoveryFail("scan_source_binding","scan evidence differs from its issued source, resolution or owned cell");
    if(preparation.scanPolicyMask && run.statistics.policyMaskSha256!==preparation.scanPolicyMask.sha256)
      discoveryFail('scan_mask_binding','Detector run does not attest the issued policy mask');
    const [w,s,e,n]=evidence.metricBounds,[cw,cs,ce,cn]=preparation.cell.bounds,pad=preparation.cell.haloMetres+evidence.resolutionMetres;
    if(!(w<e&&s<n&&e>cw&&w<ce&&n>cs&&s<cn&&w>=cw-pad&&s>=cs-pad&&e<=ce+pad&&n<=cn+pad))
      discoveryFail("scan_source_extent","prepared analysis raster is outside its issued cell and acquired halo");
    if(new Set(run.candidates.map(candidate=>candidate.stableKey)).size!==run.candidates.length)
      discoveryFail("scan_candidate_identity","detector run repeats a candidate identity");
    // Older immutable receipts remain readable. New requests must attest the
    // issued height range for every engine, including geometry and box-only
    // models; candidate eligibility is enforced separately by the current view.
    if((payload.configuration.policyVersion===discoveryScanConfiguration.policyVersion||
        payload.configuration.policyVersion==="discovery-v5.6"||payload.configuration.maximumBoulderHeightMetres!==undefined)&&
      (run.statistics.minimumBoulderHeightMetres!==(payload.configuration.minimumBoulderHeightMetres??discoveryScanConfiguration.minimumBoulderHeightMetres)||
       run.statistics.maximumBoulderHeightMetres!==(payload.configuration.maximumBoulderHeightMetres??discoveryScanConfiguration.maximumBoulderHeightMetres)))
      discoveryFail("scan_height_policy_binding","detector run differs from its issued boulder height range");
    if(run.engine==="GEOMETRY") {
      if(payload.configuration.policyVersion===discoveryScanConfiguration.policyVersion) {
        if(run.statistics.apronPolicy!==discoveryApronPolicy||
          run.statistics.apronMinimumSourceHeightExclusiveMetres!==discoveryScanConfiguration.minimumRockfallSourceHeightExclusiveMetres)
          discoveryFail("scan_apron_policy_binding","geometric run does not attest the issued rockfall source and connected-base policy");
        const attached=attachedBoulderConfiguration(run.statistics);
        if(attached.minimumAttachedBoulderHeightMetres!==discoveryScanConfiguration.minimumAttachedBoulderHeightMetres||
          attached.maximumAttachedBoulderHeightMetres!==discoveryScanConfiguration.maximumAttachedBoulderHeightMetres)
          discoveryFail("scan_attached_boulder_policy_binding","geometric run differs from its issued boulder height range");
      }
      continue;
    }
    const config=payload.configuration,stats=run.statistics,window=Number(config.terrainWindowPixels??256);
    const overlap=Math.min(Math.floor(window/2),Math.max(16,Number(config.terrainWindowOverlapPixels??32)));
    const threshold=Number(config.terrainModelScoreThreshold??0.35);
    if(stats.windowPixels!==window||stats.overlapPixels!==overlap||stats.scoreThreshold!==threshold||
      stats.objectExtentPolicy!=="NOT_APPLICABLE"||
      stats.complete!==true||stats.windowsCompleted!==stats.windowsTotal||!Number.isInteger(stats.windowsTotal)||Number(stats.windowsTotal)<0)
      discoveryFail("scan_configuration_binding","learned terrain run differs from its issued windows, threshold or completion policy");
    if(model) {
      if(stats.modelSha256!==model.sha256||stats.snapshotSha256!==model.snapshotSha256||stats.modelVersion!==model.modelVersion||
        run.candidates.some(candidate=>!model.candidateKinds.some(kind=>currentDiscoveryKind(kind)===candidate.kind)))
        discoveryFail("scan_model_binding","learned scan differs from the activated immutable model and its training snapshot");
    } else discoveryFail("scan_model_binding","learned terrain scan requires an activated model");
  }
  if(receipt.status!=="CHECKPOINT"&&received.size!==expected.size)discoveryFail("scan_engine_coverage","terminal receipt is missing a requested independent detector or empty-cell evidence");
  for(const scene of receipt.scenes??[]) {
    const preparation=payload.terrain;
    if(!preparation||scene.scene.sourceSha256!==preparation.sourceManifestSha256||scene.scene.sourceId!==preparation.source.sourceId||scene.nativeCrs!==preparation.source.nativeCrs)
      discoveryFail("scan_scene_binding","source window does not belong to this issued scan");
    const windowBounds=discoverySceneMetricBounds(scene,preparation.source.resolutionMetres);
    const runs=receipt.runs.filter(run=>run.modality===scene.scene.modality);
    if(!runs.length)discoveryFail("scan_scene_binding","source windows require the matching completed detector run");
    for(const run of runs) {
      const [west,south,east,north]=run.sourceEvidence.metricBounds,resolution=run.sourceEvidence.resolutionMetres;
      const columns=(east-west)/resolution,rows=(north-south)/resolution;
      const window=scene.scene.window;
      const offsetColumn=(scene.transform[2]-west)/resolution,offsetRow=(north-scene.transform[5])/resolution;
      if(Math.abs(offsetColumn-Math.round(offsetColumn))>1e-6||Math.abs(offsetRow-Math.round(offsetRow))>1e-6||offsetColumn< -1e-6||offsetRow< -1e-6||
        Math.abs(columns-Math.round(columns))>1e-6||Math.abs(rows-Math.round(rows))>1e-6||
        offsetColumn+window.column+window.width>Math.round(columns)||offsetRow+window.row+window.height>Math.round(rows)||
        windowBounds[0]<west-1e-6||windowBounds[1]<south-1e-6||windowBounds[2]>east+1e-6||windowBounds[3]>north+1e-6)
        discoveryFail("scan_scene_raster_binding","scene transform or pixel window differs from its issued analysis raster");
    }
    if(!receipt.artifacts.some(artifact=>artifact.sha256===scene.scene.raster.sha256&&artifact.key===scene.scene.raster.key&&
      artifact.byteSize===scene.scene.raster.byteSize&&artifact.mediaType===scene.scene.raster.mediaType))
      discoveryFail("scan_scene_artifact_binding","scene raster must be a declared artifact of this scan");
  }
}

function validatePointReceipt(payload:DiscoveryScanPayload,receipt:Receipt){
  const preparation=payload.terrain,measurement=receipt.pointMeasurement;
  const modular=payload.detectors;
  const independent=payload.configuration.pointPolicy===discoveryPointPolicy;
  if(preparation?.source.format!=='LAS_LAZ'||!preparation.source.pointCloud||preparation.scanPolicyMask?.version!=='mandatory-exclusion-v2'||
    payload.models?.lidar||payload.models?.visual||payload.imagery||receipt.noData?.length||receipt.scenes?.length||receipt.measurements?.length||
    receipt.runs.some(run=>run.engine!=='POINT_CLOUD_V1'||run.modality!=='LIDAR'||run.sourceEvidence.format!=='LAS_LAZ'))
    discoveryFail('point_cloud_required','Point-cloud work cannot publish raster detections, raster models or unverified masks');
  if(receipt.status==='CHECKPOINT'){
    if(!receipt.checkpoint||receipt.checkpoint.mediaType!=='application/json'||receipt.checkpoint.byteSize>32*1024**2||receipt.runs.length||measurement||receipt.pointExcerpts?.length||!receipt.artifacts.some(a=>a.sha256===receipt.checkpoint!.sha256&&a.key===receipt.checkpoint!.key))
      discoveryFail('point_checkpoint_binding','A resumable point scan requires a bounded retained checkpoint and no partial detections');
    return;
  }
  if(receipt.status!=='COMPLETED'||receipt.runs.length!==1||!measurement)discoveryFail('point_cloud_incomplete','A completed point-cloud scan requires its measured coverage and source-bound run');
  const p=preparation!,run=receipt.runs[0]!,m=measurement!.evidence;
  const retained=(artifact:Receipt['artifacts'][number])=>receipt.artifacts.some(a=>a.key===artifact.key&&a.sha256===artifact.sha256&&a.byteSize===artifact.byteSize&&a.mediaType===artifact.mediaType);
  const sameBounds=(bounds:readonly number[]|undefined)=>bounds?.length===4&&bounds.every((v,i)=>v===p.cell.bounds[i]);
  if(run.sourceEvidence.sourceId!==p.source.sourceId||run.sourceEvidence.sourceSha256!==p.sourceManifestSha256||run.sourceEvidence.crs!==p.source.nativeCrs||
    !sameBounds(run.sourceEvidence.coreBounds)||m.sourceId!==p.source.sourceId||m.sourceSha256!==p.sourceManifestSha256||m.crs!==p.source.nativeCrs||!sameBounds(m.coreBounds)||
    m.maskSha256!==p.scanPolicyMask!.sha256||run.statistics.policyMaskSha256!==m.maskSha256||run.statistics.pointPolicy!==(modular?SCANNER_MODULAR_POLICY:independent?discoveryPointPolicy:'supported-surfaces-v1')||
    run.statistics.complete!==true||run.statistics.windowsCompleted!==m.windowsCompleted||run.statistics.windowsTotal!==m.windowsTotal||
    run.statistics.eligibleCorePoints!==m.eligibleCorePoints||run.statistics.totalCorePoints!==m.totalCorePoints||run.statistics.excludedCorePoints!==m.excludedCorePoints||m.eligibleCorePoints+m.excludedCorePoints>m.totalCorePoints||m.meanPointSpacingMetres!==p.source.resolutionMetres||!retained(measurement!.artifact)||measurement!.artifact.byteSize>5*1024**2||
    measurement!.artifact.mediaType!=='application/json'||receipt.artifacts.some(a=>a.mediaType==='image/tiff'))
    discoveryFail('point_cloud_binding','Point-cloud evidence differs from its issued cell, mask or source');
  if(payload.configuration.coverageVersion==='native-point-coverage-v1'&&(!m.coverage||
    !Number.isSafeInteger(payload.configuration.resultGeneration)||Number(payload.configuration.resultGeneration)<1))
    discoveryFail('point_coverage_required','This rescan requires spatial point coverage and its immutable request generation');
  if(m.coverage&&((m.coverage.assessed===null)!==(m.coverage.assessedSquareMetres===0)||
    m.eligibleCorePoints===0&&m.coverage.assessed!==null))
    discoveryFail('point_coverage_support','Assessed coverage requires observed eligible points');
  const [w,s,e,n]=p.cell.bounds,h=p.cell.haloMetres;
  const expectedWindows=(Math.ceil(e/64)-Math.floor(w/64))*(Math.ceil(n/64)-Math.floor(s/64));
  const attached=attachedBoulderConfiguration(run.statistics);
  const legacyPolicyMismatch=!modular&&(run.statistics.minimumBoulderHeightMetres!==2||run.statistics.maximumBoulderHeightMetres!==10||
    attached.minimumAttachedBoulderHeightMetres!==2||attached.maximumAttachedBoulderHeightMetres!==10||
    run.statistics.apronMinimumSourceHeightExclusiveMetres!==20||run.statistics.apronPolicy!==(independent?'point-source-face-v2':'point-connected-gentle-base-v1'));
  if(m.windowsTotal!==expectedWindows||legacyPolicyMismatch)
    discoveryFail('point_configuration_binding','Point run differs from its issued windows or eligibility policy');
  if(modular&&!modular.shadow&&(!Number.isFinite(run.statistics.maximumWindowSeconds)||Number(run.statistics.maximumWindowSeconds)<0||Number(run.statistics.maximumWindowSeconds)>90||receipt.resources.peakRssMiB>1280))
    discoveryFail('detector_resource_budget','The combined active detector set exceeds its qualified native processing budget');
  if(modular&&(run.statistics.algorithmSha256!==modular.algorithmSha256||run.statistics.shadow!==modular.shadow||run.statistics.apronPolicy!=='connected-receiving-terrain-v1'))discoveryFail('detector_algorithm_binding','Detector evaluation differs from its issued implementation');
  const expected=[...new Set(p.source.assets.filter(a=>a.metricBounds[0]<e+h&&a.metricBounds[2]>w-h&&a.metricBounds[1]<n+h&&a.metricBounds[3]>s-h).map(a=>a.sha256))].sort();
  if(JSON.stringify(expected)!==JSON.stringify([...m.sourceSha256s].sort()))discoveryFail('point_source_assets','Point-cloud coverage must account for every admitted source file');
  const keys=new Set(run.candidates.map(c=>c.stableKey)),accounted=new Set<string>();
  if(keys.size!==run.candidates.length)discoveryFail('point_candidate_identity','Duplicate point candidate identity');
  for(const candidate of run.candidates){
    const height=candidate.metrics.heightMetres;
    if(modular){
      const evidence=candidate.detectionEvidence;
      if(!evidence||!candidate.pointEvidence||!['CLIMBING_FEATURE','SCOUTING_AREA','POTENTIAL_CLIFF'].includes(candidate.kind)||
        (candidate.kind==='POTENTIAL_CLIFF')!==evidence.detectors.includes('CLIFF_FACES')||
        candidate.kind==='POTENTIAL_CLIFF'&&(evidence.detectors.length!==1||height===null||height<8||(evidence.evaluation.faceWidthMetres??0)<6)||
        (candidate.kind==='SCOUTING_AREA')!==(evidence.scope==='AREA')||evidence.detectors.some(d=>evidence.qualification[d]!==modular.qualification[d])||
        (candidate.pointEvidence.surfacePoints??0)<1||evidence.evaluation.landing==='MEASURED'&&!candidate.base)
        discoveryFail('detector_evidence_binding','Every proposal must retain its own detector evidence and qualification');
      continue;
    }
    if(candidate.detectionEvidence)discoveryFail('detector_policy_binding','Expanded detector evidence requires the issued modular policy');
    if(!candidate.pointEvidence||height===null||(candidate.kind==='CLIFF_TO_APRON'?height<=20:height<2||height>10))
      discoveryFail('point_candidate_support','Candidates must retain point support and the requested height range');
    if(independent&&(!candidate.measurementStatus||candidate.metrics.faceSlopeDegrees===null||candidate.metrics.faceSlopeDegrees<45||
      (candidate.pointEvidence.facePoints??0)<12||(candidate.pointEvidence.surfacePoints??0)<30||
      candidate.kind==='CLIFF_TO_APRON'&&!candidate.sourceFace||
      (candidate.measurementStatus.base==='MEASURED')!==Boolean(candidate.base)))
      discoveryFail('point_candidate_measurements','Native proposals must state measured support and unresolved geometry explicitly');
  }
  for(const excerpt of receipt.pointExcerpts??[]){
    if(!keys.has(excerpt.stableKey)||accounted.has(excerpt.stableKey)||!retained(excerpt.artifact))discoveryFail('point_excerpt_binding','Excerpt does not bind one retained candidate');
    accounted.add(excerpt.stableKey);
  }
  for(const omitted of receipt.omittedPointExcerpts??[]){
    if(!keys.has(omitted.stableKey)||accounted.has(omitted.stableKey))discoveryFail('point_excerpt_binding','Excerpt omission does not bind one candidate');
    accounted.add(omitted.stableKey);
  }
  if(accounted.size!==keys.size)discoveryFail('point_excerpt_accounting','Every candidate needs a bounded excerpt or an explicit omission reason');
}

import type { DiscoveryScanPayload, DiscoveryScanReceiptSchema } from "@topomare/rockdev-contracts";
import type { z } from "zod";
import { discoveryFail } from "./discovery-support.js";
import { discoverySceneMetricBounds } from "./discovery-scene-geometry.js";
import { discoveryApronPolicy, discoveryScanConfiguration } from "./discovery-scan-policy.js";
import { validateDiscoverySurfaceRun } from "./discovery-visual-surface-context.js";

type Receipt=z.infer<typeof DiscoveryScanReceiptSchema>;
const owlRevision="cbc355fb364588351c5d51c7f74465e8e7ec6f72";
/** Publication must account for every independently requested detector. A
 * resumable receipt may contain a subset, but cannot substitute another source,
 * model, spatial window or bootstrap policy. */
export function validateDiscoveryScanReceipt(payload:DiscoveryScanPayload,receipt:Receipt) {
  const expected=new Set<string>();
  if(payload.terrain){expected.add("GEOMETRY");if(payload.models?.lidar)expected.add("TERRAIN_FCN");}
  if(payload.imagery)expected.add(payload.models?.visual?"VISUAL_DETECTOR":"OWL_VIT");
  const emptyModalities=new Set<string>();
  for(const {evidence,artifact} of receipt.noData??[]) {
    const preparation=evidence.modality==="LIDAR"?payload.terrain:payload.imagery;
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
    if(evidence.modality==="LIDAR"){expected.delete("GEOMETRY");expected.delete("TERRAIN_FCN");}
    else {expected.delete("VISUAL_DETECTOR");expected.delete("OWL_VIT");}
  }
  const received=new Set<string>();
  for(const run of receipt.runs) {
    validateDiscoverySurfaceRun(payload,run);
    if(!expected.has(run.engine)||received.has(run.engine))discoveryFail("scan_engine_binding","receipt has an unexpected or repeated detector engine");
    received.add(run.engine);
    const terrain=run.engine==="GEOMETRY"||run.engine==="TERRAIN_FCN",preparation=terrain?payload.terrain:payload.imagery;
    const model=terrain?payload.models?.lidar:payload.models?.visual;
    const evidence=run.sourceEvidence;
    if(!preparation||run.modality!==(terrain?"LIDAR":"VISUAL")||evidence.sourceId!==preparation.source.sourceId||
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
        if(run.statistics.minimumLowCliffHeightMetres!==discoveryScanConfiguration.minimumLowCliffHeightMetres||
          run.statistics.maximumLowCliffHeightMetres!==discoveryScanConfiguration.maximumLowCliffHeightMetres)
          discoveryFail("scan_short_cliff_policy_binding","geometric run differs from its issued short-cliff height range");
      }
      continue;
    }
    const config=payload.configuration,stats=run.statistics,window=Number(config[terrain?"terrainWindowPixels":"visualWindowPixels"]??256);
    const overlap=Math.min(Math.floor(window/2),Math.max(16,Number(config[terrain?"terrainWindowOverlapPixels":"visualWindowOverlapPixels"]??(terrain?32:128))));
    const threshold=Number(config[terrain?"terrainModelScoreThreshold":"visualScoreThreshold"]??(model||terrain?0.35:0.03));
    if(stats.windowPixels!==window||stats.overlapPixels!==overlap||stats.scoreThreshold!==threshold||
      stats.objectExtentPolicy!==(terrain?"NOT_APPLICABLE":config.objectExtentPolicy??"individual-object-extent-v1")||
      stats.complete!==true||stats.windowsCompleted!==stats.windowsTotal||!Number.isInteger(stats.windowsTotal)||Number(stats.windowsTotal)<0)
      discoveryFail("scan_configuration_binding","learned or visual run differs from its issued windows, threshold or completion policy");
    if(model) {
      if(stats.modelSha256!==model.sha256||stats.snapshotSha256!==model.snapshotSha256||stats.modelVersion!==model.modelVersion||
        run.candidates.some(candidate=>!model.candidateKinds.includes(candidate.kind as "BOULDER"|"LOW_CLIFF")))
        discoveryFail("scan_model_binding","learned scan differs from the activated immutable model and its training snapshot");
    } else if(stats.modelVersion!==`owlvit-${owlRevision}-${String(config.bootstrapPolicy??discoveryScanConfiguration.bootstrapPolicy)}`||stats.modelSha256!==undefined||stats.snapshotSha256!==undefined)
      discoveryFail("scan_model_binding","visual bootstrap differs from the reviewed model and prompt policy");
  }
  if(receipt.status!=="CHECKPOINT"&&received.size!==expected.size)discoveryFail("scan_engine_coverage","terminal receipt is missing a requested independent detector or empty-cell evidence");
  for(const scene of receipt.scenes??[]) {
    const preparation=scene.scene.modality==="LIDAR"?payload.terrain:payload.imagery;
    if(!preparation||scene.scene.sourceSha256!==preparation.sourceManifestSha256||scene.scene.sourceId!==preparation.source.sourceId||scene.nativeCrs!==preparation.source.nativeCrs)
      discoveryFail("scan_scene_binding","source window does not belong to this issued scan");
    const windowBounds=discoverySceneMetricBounds(scene,preparation.source.resolutionMetres);
    const runs=receipt.runs.filter(run=>run.modality===scene.scene.modality);
    if(!runs.length)discoveryFail("scan_scene_binding","source windows require the matching completed detector run");
    for(const run of runs) {
      const [west,south,east,north]=run.sourceEvidence.metricBounds,resolution=run.sourceEvidence.resolutionMetres;
      const columns=(east-west)/resolution,rows=(north-south)/resolution;
      const window=scene.scene.window;
      if(Math.abs(scene.transform[2]-west)>1e-6||Math.abs(scene.transform[5]-north)>1e-6||
        Math.abs(columns-Math.round(columns))>1e-6||Math.abs(rows-Math.round(rows))>1e-6||
        window.column+window.width>Math.round(columns)||window.row+window.height>Math.round(rows)||
        windowBounds[0]<west-1e-6||windowBounds[1]<south-1e-6||windowBounds[2]>east+1e-6||windowBounds[3]>north+1e-6)
        discoveryFail("scan_scene_raster_binding","scene transform or pixel window differs from its issued analysis raster");
    }
    if(!receipt.artifacts.some(artifact=>artifact.sha256===scene.scene.raster.sha256&&artifact.key===scene.scene.raster.key&&
      artifact.byteSize===scene.scene.raster.byteSize&&artifact.mediaType===scene.scene.raster.mediaType))
      discoveryFail("scan_scene_artifact_binding","scene raster must be a declared artifact of this scan");
  }
}

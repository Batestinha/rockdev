import {createHash} from "node:crypto";
const requireValue=(condition,message)=>{if(!condition)throw new Error(`national_geospatial_manifest_invalid:${message}`);};
const canonical=value=>value===null||typeof value!=="object"?JSON.stringify(value):Array.isArray(value)?`[${value.map(canonical).join(",")}]`:
  `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
export function validateNationalGeospatialDeployment(manifest,environment) {
  requireValue(manifest.schemaVersion===4&&manifest.contract==="topomare.rockdev.geospatial-deployment.v4","version");
  const catalog=manifest.catalog;
  requireValue(manifest.environment==="PRODUCTION"&&manifest.usageClass==="NON_COMMERCIAL"&&manifest.publicMapOrigin==="https://rockdev.topomare.de","scope");
  requireValue(catalog?.schemaVersion===4&&catalog.contract==="topomare.rockdev.map-catalog.v4"&&catalog.use==="NON_COMMERCIAL","catalog");
  requireValue(typeof manifest.previousCatalogVersion==="string"&&manifest.previousCatalogVersion!==catalog.catalogVersion,"revision");
  requireValue(Array.isArray(catalog.sources)&&catalog.sources.length<=1000&&Array.isArray(catalog.coverage)&&catalog.coverage.length<=10000,"bounded_catalog");
  requireValue(new Set(catalog.sources.map(s=>s.sourceId)).size===catalog.sources.length,"source_ids");
  const sourceById=new Map(catalog.sources.map(s=>[s.sourceId,s]));
  requireValue(sourceById.get("ortofotos")?.mosaic===true&&sourceById.get("ortofotos")?.kind==="XYZ_RASTER","imagery_mosaic");
  requireValue(["MAINLAND","MADEIRA","AZORES"].every(t=>catalog.coverage.some(c=>c.territory===t)),"all_territories");
  const surface=sourceById.get("portugal-copernicus-dsm");
  requireValue(surface?.terrainModel==="DSM"&&surface.terrainPurpose==="VISUALIZATION"&&surface.verticalDatum!=="CASCAIS_HEIGHT","surface_model");
  for(const c of catalog.coverage)requireValue(!c.detectorEligible||(c.product==="DTM"&&typeof c.resolutionMetres==="number"&&c.resolutionMetres<=2&&c.verticalDatum&&c.rights?.analysisAllowed),"detector_eligibility");
  requireValue(Array.isArray(manifest.artifacts)&&manifest.artifacts.length>=1&&manifest.artifacts.length<=8192,"inventory_bound");
  const artifacts=new Map(manifest.artifacts.map(a=>[a.sourceId,a]));
  requireValue(artifacts.size===manifest.artifacts.length&&new Set(manifest.artifacts.map(a=>a.fileName)).size===artifacts.size&&new Set(manifest.artifacts.map(a=>a.artifactId)).size===artifacts.size,"artifact_ids");
  const bindings=catalog.sources.filter(s=>"archiveUrl" in s);
  for(const s of bindings)requireValue(s.rights?.redistributionAllowed===true,"redistribution_rights");
  const routing=catalog.trailRoutingGraph;
  if(routing?.contract==="topomare.rockdev.trail-routing-graph.v2") {
    requireValue(Array.isArray(routing.shards)&&routing.shards.length<=4096&&routing.shards.length>0,"routing_shards");
    requireValue(new Set(routing.shards.map(s=>s.shardId)).size===routing.shards.length,"routing_ids");
    for(const shard of routing.shards) {
      requireValue(shard.graphVersion===routing.graphVersion&&shard.sourceSnapshot===routing.sourceSnapshot,"routing_snapshot");
      bindings.push({...shard,sourceId:shard.shardId});
    }
  } else if(routing)bindings.push({...routing,sourceId:"arrabida-trail-routing"});
  requireValue(bindings.length===artifacts.size,"exact_inventory");
  for(const b of bindings) {
    const a=artifacts.get(b.sourceId);
    requireValue(a&&a.sha256===b.archiveSha256&&a.byteSize===b.archiveByteSize&&/^[a-f0-9]{64}$/.test(a.sha256)&&Number.isSafeInteger(a.byteSize)&&a.byteSize>0&&a.byteSize<=64*1024**3,"artifact_binding");
    requireValue(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(pmtiles|pbf)$/.test(a.fileName)&&b.archiveUrl===`${manifest.publicMapOrigin}/maps/${a.fileName}`&&a.acquisitionUrl===`${manifest.publicMapOrigin}/acquisition/${a.fileName}`,"artifact_path");
  }
  const render=sourceById.get("arrabida-terrain-render");
  requireValue(render?.terrainPurpose==="VISUALIZATION"&&render.displayExaggeration===1&&
    render.derivation?.algorithm==="BILATERAL_SIGMA1_RANGE1_5_RADIUS3_TERRARIUM_V2","display_terrain_policy");
  requireValue(Array.isArray(manifest.derivationReceipts)&&manifest.derivationReceipts.length<=100,"local_derivations");
  const renderReceipt=manifest.derivationReceipts.find(d=>d.kind==="TERRAIN_RENDER"&&d.receiptSha256===render.derivation.receiptSha256);
  requireValue(renderReceipt&&/^sha256:[a-f0-9]{64}$/.test(renderReceipt.toolImageDigest)&&
    renderReceipt.outputs.some(o=>o.artifactId===artifacts.get(render.sourceId)?.artifactId&&o.sha256===render.archiveSha256),"display_terrain_receipt");
  const catalogIds=new Set([...catalog.sources.map(s=>s.sourceId),...bindings.map(b=>b.sourceId)]),artifactIds=new Set(manifest.artifacts.map(a=>a.artifactId));
  for(const [list,available] of [[manifest.changedCatalogIds,catalogIds],[manifest.changedArtifactIds,artifactIds]])requireValue(Array.isArray(list)&&list.length>0&&new Set(list).size===list.length&&list.every(id=>available.has(id)),"changed_ids");
  requireValue(Array.isArray(manifest.nationalDerivations)&&manifest.nationalDerivations.length>0&&manifest.nationalDerivations.length<=100,"derivations");
  for(const d of manifest.nationalDerivations) {
    requireValue(["NATIONAL_DSM","NATIONAL_TRAILS"].includes(d.kind)&&createHash("sha256").update(canonical(d.receipt)).digest("hex")===d.receiptSha256,"receipt_digest");
    requireValue(Array.isArray(d.outputs)&&d.outputs.length>0&&d.outputs.every(o=>manifest.artifacts.some(a=>a.artifactId===o.artifactId&&a.sha256===o.sha256)),"receipt_outputs");
  }
  if(environment) {
    // Current deployment archives remain bound to their installed immutable inventory.
    requireValue(artifacts.get("arrabida-ortofotos-2025")?.fileName===environment.get("ROCKDEV_MAP_IMAGERY_FILE_NAME"),"current_imagery");
    requireValue(artifacts.get("arrabida-terrain-render")?.fileName===environment.get("ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME"),"current_terrain");
    const geology=environment.get("ROCKDEV_MAP_GEOLOGY_FILE_NAME")??"";
    requireValue(geology===""||[...artifacts.values()].some(a=>a.fileName===geology&&sourceById.get(a.sourceId)?.role==="GEOLOGY_BASEMAP"),"current_geology");
  }
}

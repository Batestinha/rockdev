import {createHash} from "node:crypto";
const requireValue=(condition,message)=>{if(!condition)throw new Error(`national_geospatial_manifest_invalid:${message}`);};
const canonical=value=>value===null||typeof value!=="object"?JSON.stringify(value):Array.isArray(value)?`[${value.map(canonical).join(",")}]`:
  `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
export function validateNationalGeospatialDeployment(manifest,environment) {
  const retirement=manifest.schemaVersion===5&&manifest.contract==="topomare.rockdev.geospatial-deployment.v5";
  requireValue(retirement||(manifest.schemaVersion===4&&manifest.contract==="topomare.rockdev.geospatial-deployment.v4"),"version");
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
  if(!retirement||catalog.sources.some(source=>source.role==="LIDAR_DEM"))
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
  } else requireValue(!routing,"national_routing_required");
  if(retirement){
    requireValue(!routing&&/^[a-f0-9]{64}$/.test(manifest.previousManifestSha256),"retirement_evidence");
    requireValue(Array.isArray(manifest.retiredArtifacts)&&manifest.retiredArtifacts.length>0&&manifest.retiredArtifacts.length<=4096,"retired_graphs");
    for(const old of manifest.retiredArtifacts)requireValue(old.fileName.endsWith('.pbf')&&/^[a-f0-9]{64}$/.test(old.sha256)&&
      Number.isSafeInteger(old.byteSize)&&old.byteSize>0&&!artifacts.has(old.sourceId)&&
      old.acquisitionUrl===`${manifest.publicMapOrigin}/acquisition/${old.fileName}`&&
      manifest.changedArtifactIds.includes(old.artifactId),"retired_graph_identity");
  }
  requireValue(bindings.length===artifacts.size,"exact_inventory");
  for(const b of bindings) {
    const a=artifacts.get(b.sourceId);
    requireValue(a&&a.sha256===b.archiveSha256&&a.byteSize===b.archiveByteSize&&/^[a-f0-9]{64}$/.test(a.sha256)&&Number.isSafeInteger(a.byteSize)&&a.byteSize>0&&a.byteSize<=64*1024**3,"artifact_binding");
    requireValue(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(pmtiles|pbf)$/.test(a.fileName)&&b.archiveUrl===`${manifest.publicMapOrigin}/maps/${a.fileName}`&&a.acquisitionUrl===`${manifest.publicMapOrigin}/acquisition/${a.fileName}`,"artifact_path");
  }
  requireValue(catalog.sources.every(s=>!s.sourceId.startsWith("arrabida-")&&!(s.role==="IMAGERY_BASEMAP"&&"archiveUrl" in s)),"retired_regional_archives");
  requireValue(catalog.coverage.every(c=>c.product!=="ORTHOPHOTO"||c.hosted.length===0),"online_orthophotos");
  requireValue(Array.isArray(manifest.derivationReceipts)&&manifest.derivationReceipts.length<=100,"local_derivations");
  const catalogIds=new Set([...catalog.sources.map(s=>s.sourceId),...bindings.map(b=>b.sourceId)]),artifactIds=new Set(manifest.artifacts.map(a=>a.artifactId));
  for(const [list,available] of [[manifest.changedCatalogIds,catalogIds],[manifest.changedArtifactIds,retirement?new Set([...artifactIds,...manifest.retiredArtifacts.map(a=>a.artifactId)]):artifactIds]])requireValue(Array.isArray(list)&&list.length>0&&new Set(list).size===list.length&&list.every(id=>available.has(id)),"changed_ids");
  requireValue(Array.isArray(manifest.nationalDerivations)&&manifest.nationalDerivations.length>0&&manifest.nationalDerivations.length<=100,"derivations");
  for(const d of manifest.nationalDerivations) {
    requireValue(["NATIONAL_DSM","NATIONAL_TRAILS"].includes(d.kind)&&createHash("sha256").update(canonical(d.receipt)).digest("hex")===d.receiptSha256,"receipt_digest");
    requireValue(Array.isArray(d.outputs)&&d.outputs.length>0&&d.outputs.every(o=>[...manifest.artifacts,...(retirement?manifest.retiredArtifacts:[])].some(a=>a.artifactId===o.artifactId&&a.sha256===o.sha256)),"receipt_outputs");
  }
  if(environment)requireValue(!["ROCKDEV_MAP_IMAGERY_FILE_NAME","ROCKDEV_MAP_GEOLOGY_FILE_NAME","ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME"].some(k=>environment.has(k)),"retired_map_environment");
}

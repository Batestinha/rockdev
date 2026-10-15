import {createHash} from "node:crypto";
const requireValue=(condition,message)=>{if(!condition)throw new Error(`national_geospatial_manifest_invalid:${message}`);};
const canonical=value=>value===null||typeof value!=="object"?JSON.stringify(value):Array.isArray(value)?`[${value.map(canonical).join(",")}]`:
  `{${Object.keys(value).sort().map(key=>`${JSON.stringify(key)}:${canonical(value[key])}`).join(",")}}`;
export function validateNationalGeospatialDeployment(manifest,environment) {
  const authority=manifest.schemaVersion===7&&manifest.contract==='topomare.rockdev.geospatial-deployment.v7';
  const outdoor=authority||manifest.schemaVersion===6&&manifest.contract==='topomare.rockdev.geospatial-deployment.v6';
  const retirement=manifest.schemaVersion===5&&manifest.contract==="topomare.rockdev.geospatial-deployment.v5";
  requireValue(outdoor||retirement||(manifest.schemaVersion===4&&manifest.contract==="topomare.rockdev.geospatial-deployment.v4"),"version");
  const catalog=manifest.catalog;
  requireValue(manifest.environment==="PRODUCTION"&&manifest.usageClass==="NON_COMMERCIAL"&&manifest.publicMapOrigin==="https://rockdev.topomare.de","scope");
  requireValue((authority?catalog?.schemaVersion===6&&catalog.contract==='topomare.rockdev.map-catalog.v6':outdoor?catalog?.schemaVersion===5&&catalog.contract==='topomare.rockdev.map-catalog.v5':catalog?.schemaVersion===4&&catalog.contract==='topomare.rockdev.map-catalog.v4')&&catalog.use==="NON_COMMERCIAL","catalog");
  requireValue(typeof manifest.previousCatalogVersion==="string"&&manifest.previousCatalogVersion!==catalog.catalogVersion,"revision");
  requireValue(Array.isArray(catalog.sources)&&catalog.sources.length<=1000&&Array.isArray(catalog.coverage)&&catalog.coverage.length<=10000,"bounded_catalog");
  requireValue(new Set(catalog.sources.map(s=>s.sourceId)).size===catalog.sources.length,"source_ids");
  const sourceById=new Map(catalog.sources.map(s=>[s.sourceId,s]));
  requireValue(sourceById.get("ortofotos")?.mosaic===true&&sourceById.get("ortofotos")?.kind==="XYZ_RASTER","imagery_mosaic");
  requireValue(["MAINLAND","MADEIRA","AZORES"].every(t=>catalog.coverage.some(c=>c.territory===t)),"all_territories");
  const surface=sourceById.get("portugal-copernicus-dsm");
  if(outdoor){
    if(surface)requireValue(surface.terrainModel==='DSM'&&surface.terrainPurpose==='VISUALIZATION'&&surface.verticalDatum!=='CASCAIS_HEIGHT','surface_model');
    const mainland=sourceById.get('dgt-mainland-topographic-terrain');
    if(mainland)requireValue(mainland.terrainModel==='DTM'&&mainland.terrainPurpose==='VISUALIZATION'&&mainland.verticalDatum==='CASCAIS_HEIGHT','mainland_terrain');
  }else if(!retirement||catalog.sources.some(source=>source.role==="LIDAR_DEM"))
    requireValue(surface?.terrainModel==="DSM"&&surface.terrainPurpose==="VISUALIZATION"&&surface.verticalDatum!=="CASCAIS_HEIGHT","surface_model");
  for(const c of catalog.coverage)requireValue(!c.detectorEligible||(c.product==="DTM"&&typeof c.resolutionMetres==="number"&&c.resolutionMetres<=2&&c.verticalDatum&&c.rights?.analysisAllowed),"detector_eligibility");
  requireValue(Array.isArray(manifest.artifacts)&&manifest.artifacts.length>=1&&manifest.artifacts.length<=8192,"inventory_bound");
  const artifacts=new Map(manifest.artifacts.map(a=>[a.sourceId,a]));
  requireValue(artifacts.size===manifest.artifacts.length&&new Set(manifest.artifacts.map(a=>a.fileName)).size===artifacts.size&&new Set(manifest.artifacts.map(a=>a.artifactId)).size===artifacts.size,"artifact_ids");
  const bindings=catalog.sources.filter(s=>"archiveUrl" in s);
  for(const s of bindings)requireValue(s.rights?.redistributionAllowed===true,"redistribution_rights");
  if(authority)for(const source of catalog.sources.filter(s=>s.role==='AUTHORITY_ROUTES')){
    const snapshot=source.authorityRouteSnapshot,e=snapshot?.evidence;
    requireValue(source.kind==='VECTOR_PMTILES'&&source.vectorSchema==='ROCKDEV_AUTHORITY_ROUTES_V1'&&source.sourceLayer==='authority_routes'&&
      source.minimumZoom===0&&snapshot?.contract==='topomare.rockdev.authority-routes.v1'&&source.sourceId==='authority-routes-'+snapshot.sourceKey&&
      /^[a-f0-9]{64}$/.test(snapshot.snapshotSha256)&&Number.isInteger(snapshot.featureCount)&&snapshot.featureCount>0&&snapshot.featureCount<=5000&&
      /^[a-f0-9]{64}$/.test(e?.sha256)&&Number.isSafeInteger(e?.byteSize)&&e.byteSize>0&&e.byteSize<=256*1024**2,'authority_source');
    bindings.push({sourceId:source.sourceId+':evidence',archiveUrl:e.url,archiveSha256:e.sha256,archiveByteSize:e.byteSize});
  }
  if(outdoor){
    for(const source of catalog.coverage)for(const [index,archive] of source.hosted.entries()){
      requireValue(source.rights?.redistributionAllowed===true,'hosted_redistribution_rights');
      if(bindings.some(b=>b.archiveUrl===archive.archiveUrl&&b.archiveSha256===archive.archiveSha256&&b.archiveByteSize===archive.archiveByteSize))continue;
      bindings.push({...archive,sourceId:index===0?source.sourceId:`${source.sourceId}-${index}`});
    }
    requireValue(Array.isArray(catalog.navigationDatasets)&&catalog.navigationDatasets.length<=1000,'navigation_bound');
    requireValue(new Set(catalog.navigationDatasets.map(d=>d.datasetId)).size===catalog.navigationDatasets.length,'navigation_ids');
    for(const dataset of catalog.navigationDatasets){
      requireValue(dataset.schemaVersion===1&&dataset.contract==='topomare.rockdev.navigation-dataset.v1'&&Array.isArray(dataset.assets)&&dataset.assets.length>=6&&dataset.assets.length<=8192,'navigation_contract');
      requireValue(/^[a-f0-9]{64}$/.test(dataset.runtimeSha256)&&/^sha256:[a-f0-9]{64}$/.test(dataset.graphBuilderImageDigest)&&typeof dataset.engineVersion==='string'&&typeof dataset.graphBuilderVersion==='string','navigation_engine');
      requireValue(new Set(dataset.assets.map(a=>a.path)).size===dataset.assets.length&&
        ['config.json','locales/en-US.json','locales/pt-PT.json'].every(path=>dataset.assets.some(a=>a.path===path))&&
        [0,1,2].every(level=>dataset.assets.some(a=>a.path.startsWith(level+'/'))),'navigation_inventory');
      requireValue(dataset.assets.every(a=>/^(?:[012]\/\d{3}\/\d{3}(?:\/\d{3})?\.gph|config\.json|locales\/(?:en-US|pt-PT)\.json)$/.test(a.path)&&
        /^[a-f0-9]{64}$/.test(a.sha256)&&Number.isSafeInteger(a.byteSize)&&a.byteSize>0&&a.byteSize<=64*1024**2)&&
        dataset.assets.reduce((n,a)=>n+a.byteSize,0)===dataset.bundle.byteSize&&dataset.bundle.byteSize<=1024**3&&
        dataset.bundle.url.endsWith('/navigation-'+dataset.bundle.sha256+'.nav'),'navigation_bytes');
      const c=dataset.coverage,g=dataset.graphBounds;
      requireValue(c&&g&&c.west<c.east&&c.south<c.north&&c.west>=g.west&&c.east<=g.east&&c.south>=g.south&&c.north<=g.north,'navigation_coverage');
      bindings.push({sourceId:'navigation:'+dataset.datasetId,archiveUrl:dataset.bundle.url,archiveSha256:dataset.bundle.sha256,archiveByteSize:dataset.bundle.byteSize});
    }
  }
  const routing=catalog.trailRoutingGraph;
  if(routing?.contract==="topomare.rockdev.trail-routing-graph.v2") {
    requireValue(Array.isArray(routing.shards)&&routing.shards.length<=4096&&routing.shards.length>0,"routing_shards");
    requireValue(new Set(routing.shards.map(s=>s.shardId)).size===routing.shards.length,"routing_ids");
    for(const shard of routing.shards) {
      requireValue(shard.graphVersion===routing.graphVersion&&shard.sourceSnapshot===routing.sourceSnapshot,"routing_snapshot");
      bindings.push({...shard,sourceId:shard.shardId});
    }
  } else requireValue(!routing,"national_routing_required");
  if(retirement||outdoor){
    requireValue(!routing&&/^[a-f0-9]{64}$/.test(manifest.previousManifestSha256),"retirement_evidence");
    requireValue(Array.isArray(manifest.retiredArtifacts)&&(outdoor||manifest.retiredArtifacts.length>0)&&manifest.retiredArtifacts.length<=4096,"retired_graphs");
    for(const old of manifest.retiredArtifacts)requireValue((outdoor?/\.(pbf|pmtiles|nav|zip)$/.test(old.fileName):old.fileName.endsWith('.pbf'))&&/^[a-f0-9]{64}$/.test(old.sha256)&&
      Number.isSafeInteger(old.byteSize)&&old.byteSize>0&&(outdoor?!manifest.artifacts.some(a=>a.artifactId===old.artifactId):!artifacts.has(old.sourceId))&&
      old.acquisitionUrl===`${manifest.publicMapOrigin}/acquisition/${old.fileName}`&&
      (outdoor||manifest.changedArtifactIds.includes(old.artifactId)),"retired_graph_identity");
  }
  requireValue(bindings.length===artifacts.size,"exact_inventory");
  for(const b of bindings) {
    const a=artifacts.get(b.sourceId);
    requireValue(a&&a.sha256===b.archiveSha256&&a.byteSize===b.archiveByteSize&&/^[a-f0-9]{64}$/.test(a.sha256)&&Number.isSafeInteger(a.byteSize)&&a.byteSize>0&&a.byteSize<=64*1024**3,"artifact_binding");
    requireValue(/^[A-Za-z0-9][A-Za-z0-9._-]{0,254}\.(pmtiles|pbf|nav|zip)$/.test(a.fileName)&&b.archiveUrl===`${manifest.publicMapOrigin}/maps/${a.fileName}`&&a.acquisitionUrl===`${manifest.publicMapOrigin}/acquisition/${a.fileName}`,"artifact_path");
  }
  requireValue(catalog.sources.every(s=>!s.sourceId.startsWith("arrabida-")&&!(s.role==="IMAGERY_BASEMAP"&&"archiveUrl" in s)),"retired_regional_archives");
  if(!outdoor)requireValue(catalog.coverage.every(c=>c.product!=="ORTHOPHOTO"||c.hosted.length===0),"online_orthophotos");
  requireValue(Array.isArray(manifest.derivationReceipts)&&manifest.derivationReceipts.length<=100,"local_derivations");
  const catalogIds=new Set([...catalog.sources.map(s=>s.sourceId),...bindings.map(b=>b.sourceId)]),artifactIds=new Set(manifest.artifacts.map(a=>a.artifactId));
  for(const [list,available] of [[manifest.changedCatalogIds,catalogIds],[manifest.changedArtifactIds,retirement||outdoor?new Set([...artifactIds,...manifest.retiredArtifacts.map(a=>a.artifactId)]):artifactIds]])requireValue(Array.isArray(list)&&list.length>0&&new Set(list).size===list.length&&list.every(id=>available.has(id)),"changed_ids");
  requireValue(Array.isArray(manifest.nationalDerivations)&&manifest.nationalDerivations.length>0&&manifest.nationalDerivations.length<=100,"derivations");
  for(const d of manifest.nationalDerivations) {
    requireValue(["NATIONAL_DSM","NATIONAL_TRAILS","NATIONAL_IMAGERY","MAINLAND_TOPOGRAPHIC_DISPLAY",...(outdoor?["OUTDOOR_DISPLAY","VALHALLA_NAVIGATION"]:[]),...(authority?["AUTHORITY_ROUTES"]:[])].includes(d.kind)&&createHash("sha256").update(canonical(d.receipt)).digest("hex")===d.receiptSha256,"receipt_digest");
    requireValue(Array.isArray(d.outputs)&&d.outputs.length>0&&d.outputs.every(o=>[...manifest.artifacts,...(retirement||outdoor?manifest.retiredArtifacts:[])].some(a=>a.artifactId===o.artifactId&&a.sha256===o.sha256)),"receipt_outputs");
  }
  if(outdoor){
    for(const dataset of catalog.navigationDatasets)requireValue(manifest.nationalDerivations.some(d=>d.kind==='VALHALLA_NAVIGATION'&&
      canonical(d.receipt.dataset)===canonical(dataset)&&d.outputs.some(o=>o.artifactId===artifacts.get('navigation:'+dataset.datasetId)?.artifactId&&o.sha256===dataset.bundle.sha256)),'navigation_receipt_binding');
    for(const source of catalog.sources.filter(s=>s.outdoorContract))requireValue(manifest.nationalDerivations.some(d=>d.kind==='OUTDOOR_DISPLAY'&&
      d.receipt.archive?.sha256===source.archiveSha256&&d.receipt.source?.snapshotAt===source.osmTimestamp),'outdoor_receipt_binding');
  }
  if(authority)for(const source of catalog.sources.filter(s=>s.role==='AUTHORITY_ROUTES'))requireValue(manifest.nationalDerivations.some(d=>d.kind==='AUTHORITY_ROUTES'&&
    canonical(d.receipt.snapshot)===canonical(source.authorityRouteSnapshot)&&
    d.outputs.some(o=>o.artifactId===artifacts.get(source.sourceId)?.artifactId&&o.sha256===source.archiveSha256)&&
    d.outputs.some(o=>o.artifactId===artifacts.get(source.sourceId+':evidence')?.artifactId&&o.sha256===source.authorityRouteSnapshot.evidence.sha256)),'authority_receipt_binding');
  if(environment)requireValue(!["ROCKDEV_MAP_IMAGERY_FILE_NAME","ROCKDEV_MAP_GEOLOGY_FILE_NAME","ROCKDEV_MAP_TERRAIN_RENDER_FILE_NAME"].some(k=>environment.has(k)),"retired_map_environment");
}

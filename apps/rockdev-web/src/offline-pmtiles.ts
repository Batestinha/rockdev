import {installNavigationDataset} from './navigation-storage.js';
import {mountOfflineGeology} from './offline-geology.js';
import {mountFrozenMapLayers} from "./offline-map-layers.js";
import {
  canonicalJson,mapCatalogV4,mapCatalogV5,assertPackImageryProvenance, assertOfflineGeologyAssets, OfflineGeologyPacketSchema, type OfflineGeologyPacket, boundsIntersect, polygonBounds, createNationalMapPackPlan,
  NationalMapPackManifestSchema, GeographicOfflineRegionSchema, type GeographicOfflineRegion,
  type NationalMapPackManifest,
  type RockdevNationalMapCatalog,
} from "@topomare/rockdev-contracts";
import { clearPortableImagery, mountPortableImagery, replacePortableMapSources } from "./portable-map-registry.js";
import type { PMTiles } from "pmtiles";
import { storeGeographicSearchRegion } from "./geographic-search-offline.js";
import {verifyApproachShardBlob} from './approach-network-worker-core.js';
import {mountPortableApproachNetworks} from './approach-network-offline.js';
import {assertBundlePadding,assertBundleTrailer,hashBlobSha256,parseBundlePmtilesHeader,readBundleEntry} from '@topomare/rockexplorer/map/offline-bundle';
import {bundleArchiveFile,replaceBundleArchives} from '@topomare/rockexplorer/map/pmtiles-protocol';
/** Rockexplorer owns the PMTiles protocol, the persisted ranges and the bundle container; Rockdev keeps its names. */
export {PersistentRangeSource,installPersistentPmtilesProtocol,openPersistentPmtiles} from '@topomare/rockexplorer/map/pmtiles-protocol';
export {parseNormalizedUstarHeader} from '@topomare/rockexplorer/map/offline-bundle';
export const hashPortableBlob=hashBlobSha256;

export interface MountedNationalMapPack {
  schemaVersion: 5|6|7|8|9|10|11|12|13; catalogVersion: string; outerSha256: string; byteSize: number;
  manifest: NationalMapPackManifest;
  navigation?:{id:string;datasetId:string}|undefined;
}
export async function verifyAndMountNationalMapPack(
  file: File, catalog: RockdevNationalMapCatalog,
  onProgress?: (completed: number, total: number) => void,
  beforeMount?: (manifest:NationalMapPackManifest)=>void|Promise<void>,
): Promise<MountedNationalMapPack> {
  const match=/^rockdev-portugal-([a-f0-9]{64})\.rockdev-map-pack$/u.exec(file.name);
  if(!match||file.size<1536||file.size>17_179_869_184)throw new Error("This is not a bounded national map bundle");
  const outerSha256=await hashPortableBlob(file,17_179_869_184,onProgress);
  if(outerSha256!==match[1])throw new Error("Map bundle bytes differ from the filename digest");
  let offset=0,manifest:NationalMapPackManifest|undefined,geographic:GeographicOfflineRegion|undefined,geology:OfflineGeologyPacket|undefined;
  const entries:{offset:number;size:number}[]=[];
  const networkFiles=new Map<string,Blob>();
  for(let index=-1;index<(manifest?.files.length??0);index++) {
    const entry=await readBundleEntry(file,offset);offset=entry.offset;
    const expected=index===-1?"manifest.json":manifest!.files[index]!.path;
    if(entry.name!==expected||offset+entry.byteSize>file.size)throw new Error("Map bundle entries differ from their frozen manifest");
    if(index===-1) {
      if(entry.byteSize<2||entry.byteSize>8*1024**2)throw new Error("Map manifest exceeds its size bound");
      const text=new TextDecoder("utf-8",{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
      manifest=NationalMapPackManifestSchema.parse(JSON.parse(text));
      const digest=async(value:unknown)=>{
        const bytes=await crypto.subtle.digest("SHA-256",new TextEncoder().encode(canonicalJson(value)));
        return [...new Uint8Array(bytes)].map(b=>b.toString(16).padStart(2,"0")).join("");
      };
      const {manifestSha256,...unsigned}=manifest;
      if(text!==canonicalJson(manifest)||await digest(unsigned)!==manifestSha256||await digest(manifest.plan)!==manifest.planSha256)
        throw new Error("Map bundle manifest digest differs");
      // Legacy bundles retain their frozen catalog, including retired sources
      // that were never selected. Compare only the maps this bundle will mount;
      // their complete source and coverage bindings must still be approved.
      const approvedCatalog=manifest.schemaVersion<12?mapCatalogV4(catalog):manifest.schemaVersion===12?mapCatalogV5(catalog):catalog;
      const legacyProjection=manifest.schemaVersion<8||((catalog.schemaVersion===5||catalog.schemaVersion===6)&&manifest.schemaVersion<12)||(catalog.schemaVersion===6&&manifest.schemaVersion===12);
      if(!legacyProjection && canonicalJson(manifest.plan.catalog)!==canonicalJson(approvedCatalog))
        throw new Error("Use the saved map data that belongs to this bundle before mounting it");
      if(legacyProjection){
        const sourceIds=new Set(manifest.files.filter(file=>file.kind==='PMTILES'||file.kind==='ORTHOPHOTO_MOSAIC')
          .map(file=>file.sourceId));
        const products=new Set(manifest.plan.catalog.sources.filter(source=>sourceIds.has(source.sourceId)).flatMap(source=>
          source.role==='IMAGERY_BASEMAP'?['ORTHOPHOTO']:source.role==='VECTOR_BASEMAP'?['VECTOR']:
          source.role==='TRAIL_OVERLAY'?['TRAILS']:source.role==='GEOLOGY_OVERLAY'?['GEOLOGY']:
          source.role==='LIDAR_DEM'?['terrainModel' in source?source.terrainModel:'DTM']:[]));
        const archiveUrls=new Set(manifest.plan.catalog.sources.filter(source=>sourceIds.has(source.sourceId))
          .flatMap(source=>'archiveUrl' in source?[source.archiveUrl]:[]));
        const stable=(value:RockdevNationalMapCatalog)=>({schemaVersion:value.schemaVersion,contract:value.contract,
          territory:value.territory,use:value.use,
          coverage:value.coverage.filter(coverage=>products.has(coverage.product)||
            [...sourceIds].some(id=>coverage.sourceId===id||coverage.sourceId.startsWith(`${id}:`))||
            coverage.hosted.some(archive=>archiveUrls.has(archive.archiveUrl))).sort((a,b)=>a.sourceId.localeCompare(b.sourceId)),
          sources:value.sources.filter(source=>sourceIds.has(source.sourceId)).sort((a,b)=>a.sourceId.localeCompare(b.sourceId))});
        if(canonicalJson(stable(manifest.plan.catalog))!==canonicalJson(stable(approvedCatalog)))
          throw new Error('The saved map sources differ from the approved source index');
      }
      const b=manifest.plan.request.bounds;
      const coverage=manifest.plan.catalog.coverage.filter(s=>s.product==="ORTHOPHOTO" &&
        polygonBounds(s.coverage).some(p=>boundsIntersect(p,[b.west,b.south,b.east,b.north])));
      const hashes=new Map<string,string>();
      for(const value of [coverage,...manifest.plan.mapLayers.layers])hashes.set(canonicalJson(value),await digest(value));
      if(manifest.schemaVersion>=11){const sources={coverage,imagery:manifest.plan.imagery};hashes.set(canonicalJson(sources),await digest(sources));}
      for(const network of manifest.plan.approachNetworks??[])hashes.set(canonicalJson(network.manifest),await digest(network.manifest));
      const expected=createNationalMapPackPlan(manifest.plan.catalog,manifest.plan.request,manifest.plan.packId,manifest.plan.createdAt,value=>{const hash=hashes.get(canonicalJson(value));if(!hash)throw Error("Unbound map source");return hash;},manifest.plan.geographicSearch,manifest.plan.mapLayers,manifest.plan.scanCoverage,manifest.plan.geology,manifest.plan.approachNetworks,manifest.plan.imagery);
      if(canonicalJson(expected)!==canonicalJson(manifest.plan))throw new Error("Offline plan differs from the approved map data and selection");
    } else {
      const binding=manifest!.files[index]!;
      if(binding.byteSize!==entry.byteSize)throw new Error("Map file size differs from its manifest");
      if(await hashPortableBlob(file.slice(offset,offset+entry.byteSize),8_589_934_592)!==binding.sha256)
        throw new Error("Map file digest differs from its manifest");
      if(binding.kind==='IMAGERY_PROVENANCE'){
        if(entry.byteSize>8*1024**2)throw Error('Imagery provenance exceeds its byte bound');
        const text=new TextDecoder('utf8',{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
        const proof=assertPackImageryProvenance(JSON.parse(text),manifest!.plan);
        if(text!==canonicalJson(proof))throw Error('Imagery provenance must be canonical');
      }else if(binding.kind==="ROUTING"||binding.kind==='NAVIGATION_BUNDLE') {
        if(binding.sha256!==binding.sourceSha256||binding.byteSize!==binding.sourceByteSize)throw new Error("Offline routing differs from its frozen graph");
      } else if(binding.kind==='APPROACH_NETWORK_MANIFEST'){
        if(entry.byteSize>8*1024**2)throw Error('Approach manifest exceeds its size bound');
        const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
        const network=manifest!.plan.approachNetworks?.find(n=>n.binding.manifestSha256===binding.sha256);
        if(!network||text!==canonicalJson(network.manifest)||binding.sourceVersion!==network.binding.releaseId)
          throw Error('Approach manifest differs from its frozen release');
      } else if(binding.kind==='APPROACH_NETWORK_SHARD'){
        const network=manifest!.plan.approachNetworks?.find(n=>n.binding.releaseId===binding.sourceVersion);
        const descriptor=network?.manifest.shards.find(s=>s.sha256===binding.sha256&&network.shardIds.includes(s.shardId));
        if(!network||!descriptor)throw Error('Approach shard is absent from the frozen selection');
        const blob=file.slice(offset,offset+entry.byteSize,'application/json');
        await verifyApproachShardBlob(network.manifest,descriptor.shardId,blob);
        networkFiles.set(binding.sha256,blob);
      } else if(binding.kind==='GEOLOGY_CONTEXT'){
        if(entry.byteSize>32*1024**2)throw Error('Offline geology exceeds its size bound');
        const text=new TextDecoder('utf-8',{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
        geology=OfflineGeologyPacketSchema.parse(JSON.parse(text));
        if(geology.schemaVersion!==(manifest!.schemaVersion>=7?2:1))throw Error('Offline geology packet version differs from the bundle');
        assertOfflineGeologyAssets(geology,manifest!.plan.geology!);
        if(text!==canonicalJson(geology)||binding.sha256!==manifest!.plan.geology?.contextSha256||
          canonicalJson(geology.bounds)!==canonicalJson(manifest!.plan.request.bounds)||geology.revision!==manifest!.plan.geology?.revision||
          geology.releaseId!==manifest!.plan.geology?.releaseId||geology.manifestSha256!==manifest!.plan.geology?.manifestSha256)
          throw Error('Offline geology differs from its frozen release or extent');
      } else if(binding.kind==='GEOLOGY_ASSET'||binding.kind==='AUTHORITY_ROUTE_EVIDENCE'){
        if(binding.sha256!==binding.sourceSha256||binding.byteSize!==binding.sourceByteSize)throw Error('Carta document differs from its retained original');
      } else if(binding.kind==="GEOGRAPHIC_SEARCH") {
        if(entry.byteSize>32*1024**2)throw new Error("Offline place search exceeds its byte bound");
        const text=new TextDecoder("utf-8",{fatal:true}).decode(await file.slice(offset,offset+entry.byteSize).arrayBuffer());
        geographic=GeographicOfflineRegionSchema.parse(JSON.parse(text));
        if(text!==canonicalJson(geographic)||canonicalJson(geographic.snapshot)!==canonicalJson(manifest!.plan.geographicSearch)||
          canonicalJson(geographic.bounds)!==canonicalJson(manifest!.plan.request.bounds))
          throw new Error("Offline place search differs from its frozen source or extent");
      } else {
        const header=parseBundlePmtilesHeader(new Uint8Array(await file.slice(offset,offset+127).arrayBuffer()),entry.byteSize);
        if(header.minimumZoom<binding.minimumZoom!||header.maximumZoom>binding.maximumZoom!)throw new Error("Offline tile zoom differs from its plan");
      }
      entries.push({offset,size:entry.byteSize});
    }
    await assertBundlePadding(file,entry);offset=entry.next;
  }
  if(!manifest)throw new Error("Offline bundle has trailing or missing bytes");
  await assertBundleTrailer(file,offset);
  await beforeMount?.(manifest);
  const navigationIndex=manifest.files.findIndex(binding=>binding.kind==='NAVIGATION_BUNDLE');
  let navigation:MountedNationalMapPack['navigation'];
  if(navigationIndex>=0){const entry=entries[navigationIndex]!;
    const installed=await installNavigationDataset(manifest.plan.navigationDataset!,new AbortController().signal,undefined,file.slice(entry.offset,entry.offset+entry.size));
    navigation={id:installed.id,datasetId:installed.dataset.datasetId};
  }
  // Validate all bytes before publishing any source into the map protocol.
  const mapBindings=manifest.files.flatMap((binding,index)=>{
    if(binding.kind==='AUTHORITY_ROUTE_EVIDENCE'||binding.kind==='NAVIGATION_BUNDLE'||binding.kind==='IMAGERY_PROVENANCE'||binding.kind==="GEOLOGY_CONTEXT"||binding.kind==="GEOLOGY_ASSET"||binding.kind==="GEOLOGY_USAGE"||binding.kind==="ROUTING"||binding.kind==="GEOGRAPHIC_SEARCH"||binding.kind==="DERIVED_RASTER"||binding.kind==="DERIVED_VALUES"||binding.kind==='APPROACH_NETWORK_MANIFEST'||binding.kind==='APPROACH_NETWORK_SHARD')return [];
    const source=manifest.plan.catalog.sources.find(s=>s.sourceId===binding.sourceId),entry=entries[index]!;
    if(!source||source.sourceVersion!==binding.sourceVersion)throw new Error("Offline map source differs from the source index");
    const url=binding.kind==="ORTHOPHOTO_MOSAIC"?`https://rockdev.invalid/portable/${outerSha256}/${index}.pmtiles`
      :"archiveUrl" in source?source.archiveUrl:undefined;
    if(!url)throw new Error("Offline source has no archive binding");
    return [{binding,source,url,archive:bundleArchiveFile(url,file,entry.offset,entry.size)}];
  });
  const rasterBindings=manifest.files.flatMap((binding,index)=>{
    if(binding.kind!=='DERIVED_RASTER'&&binding.kind!=='DERIVED_VALUES')return [];
    const entry=entries[index]!,url=`https://rockdev.invalid/portable/${outerSha256}/${index}.pmtiles`;
    return [{binding,url,archive:bundleArchiveFile(url,file,entry.offset,entry.size)}];
  });
  const usageBinding=manifest.files.flatMap((binding,index)=>{
    if(binding.kind!=='GEOLOGY_USAGE')return [];
    const entry=entries[index]!,url=`https://rockdev.invalid/portable/${outerSha256}/${index}.pmtiles`;
    return [bundleArchiveFile(url,file,entry.offset,entry.size)];
  })[0];
  if(manifest.schemaVersion>=7&&!usageBinding)throw Error('Version 7 bundle lacks frozen map usage');
  if(manifest.schemaVersion>=6&&!geology)throw Error('Map bundle lacks frozen geology');
  if(!geographic)throw new Error("This map bundle lacks its frozen place search data");
  await storeGeographicSearchRegion(geographic);
  // All validation and fallible storage work is complete. Publish synchronously.
  clearPortableImagery();
  replacePortableMapSources(mapBindings.map(({source})=>source));
  replaceBundleArchives([...mapBindings.map(({source,url,archive})=>({url,sourceVersion:source.sourceVersion,archive})),
    ...rasterBindings.map(({binding,url,archive})=>({url,sourceVersion:binding.sourceVersion,archive}))]);
  for(const {binding,source,url} of mapBindings)
    if(binding.kind==="ORTHOPHOTO_MOSAIC")mountPortableImagery(source.sourceId,source.sourceVersion,{url,minimumZoom:binding.minimumZoom!,maximumZoom:binding.maximumZoom!});
  const valueArchives=new Map<string,PMTiles>();
  for(const {binding,archive} of rasterBindings)if(binding.kind==='DERIVED_VALUES'||!valueArchives.has(binding.layerId!))valueArchives.set(binding.layerId!,archive);
  const layers=manifest.plan.mapLayers.layers.flatMap(layer=>{
    const display=rasterBindings.find(b=>b.binding.layerId===layer.id&&b.binding.kind==='DERIVED_RASTER');if(!display)return [];
    const values=rasterBindings.find(b=>b.binding.layerId===layer.id&&b.binding.kind==='DERIVED_VALUES');
    return [{...layer,tiles:'pmtiles://'+display.url,minimumZoom:display.binding.minimumZoom!,maximumZoom:display.binding.maximumZoom!,
      ...(values?{valueTiles:'pmtiles://'+values.url}:{})}];
  });
  const cartaAssets=new Map<string,string>();
  for(const [index,binding] of manifest.files.entries())if(binding.kind==='GEOLOGY_ASSET'){
    const entry=entries[index]!,artifact=manifest.plan.geology?.assets.find(a=>a.sha256===binding.sha256);
    if(!artifact)throw Error('Unbound carta artifact');
    cartaAssets.set(binding.sha256,URL.createObjectURL(file.slice(entry.offset,entry.offset+entry.size,artifact.mediaType)));
  }
  mountOfflineGeology(geology,cartaAssets,usageBinding);
  mountFrozenMapLayers({...manifest.plan.mapLayers,layers},manifest.plan.scanCoverage,valueArchives);
  mountPortableApproachNetworks(manifest.plan.approachNetworks??[],networkFiles);
  return {schemaVersion:manifest.schemaVersion,catalogVersion:catalog.catalogVersion,outerSha256,byteSize:file.size,manifest,navigation};
}

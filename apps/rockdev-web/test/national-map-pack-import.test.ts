import {emptyMapLayers,emptyScanCoverage,rasterMapLayers} from "../../../scripts/tests/map-layer-fixture.js";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { afterEach, describe, it, expect, vi } from "vitest";
import { canonicalJson,RockdevMapCatalogV5Schema,NationalMapPackPlanSchema,nationalPackTiles,assertPackImageryProvenance,NationalMapPackRequestSchema, OfflineGeologyRegionSchema, OfflineLnegRegionSchema, MapLayerCatalogSchema,
  GeographicSearchSnapshotSchema, RockdevMapCatalogV3Schema, type NationalMapPackPlan, type NavigationDataset } from "@topomare/rockdev-contracts";
import { planNationalMapPack } from "@topomare/rockdev-map-delivery";
import { nationalMapCatalog } from "../../../scripts/tests/national-map-catalog-fixture.js";
import { buildPortableV5 } from "../../../services/map-pack-worker/src/portable-v5.js";
import { verifyAndMountNationalMapPack, openPersistentPmtiles } from "../src/offline-pmtiles.js";
import {readOfflineGeology} from '../src/offline-geology.js';
import {verifyPortableV5} from '../../../services/map-pack-worker/src/portable-v5.js';
import { portableImagery, clearPortableImagery } from "../src/portable-map-registry.js";
import {authoringNetworkFixture} from './approach-network-fixture.js';
import {clearPortableApproachNetworks,savedApproachNetwork,requireSavedApproachShard} from '../src/approach-network-offline.js';
import {runApproachWorker} from '../src/approach-network-worker-core.js';
import {navigationDatasetFixture} from '../../../scripts/tests/navigation-dataset-fixture.js';
import {installNavigationDataset} from '../src/navigation-storage.js';
vi.mock('../src/navigation-storage.js',()=>({installNavigationDataset:vi.fn(async(dataset:NavigationDataset,_signal:AbortSignal,_progress:unknown,bundle:Blob)=>{
  expect(digest(new Uint8Array(await bundle.arrayBuffer()))).toBe(dataset.bundle.sha256);
  return {id:'11111111-1111-4111-8111-111111111111',dataset};
})}));

const geography=GeographicSearchSnapshotSchema.parse({snapshotId:"isolated-osm",sourceUrl:"https://example.test/portugal.osm.pbf",sourceSha256:"c".repeat(64),
  snapshotAt:"2026-09-13T20:21:20.000Z",license:"ODbL-1.0",attribution:"Isolated test",territories:["MAINLAND","MADEIRA","AZORES"]});
const digest=(bytes:Uint8Array)=>createHash("sha256").update(bytes).digest("hex");
const legacy=RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(new URL("../../../scripts/tests/current-geospatial-fixture.json",import.meta.url),"utf8")).catalog);
const catalog=nationalMapCatalog(legacy);
afterEach(()=>{clearPortableImagery();clearPortableApproachNetworks();vi.unstubAllGlobals();});

describe("verified national map bundle import",()=>{
  it("validates the complete catalog plan before publication and replaces the previously mounted layers",async()=>{
    // Hashing uses the same real bytes; the browser's separate Worker thread is
    // substituted only because this test runs without a window.
    class HashWorker {
      onmessage?: (event:{data:unknown})=>void;
      postMessage({blob,maximumBytes}:{blob:Blob;maximumBytes:number}) {
        void blob.arrayBuffer().then(bytes=>this.onmessage?.({data:blob.size>maximumBytes
          ?{type:"ERROR",message:"Too large"}:{type:"COMPLETE",byteSize:blob.size,sha256:digest(new Uint8Array(bytes))}}));
      }
      terminate() {}
    }
    vi.stubGlobal("Worker",HashWorker);
    const stores=new Map<string,Map<string,Response>>();let writes=0;
    vi.stubGlobal("caches",{keys:async()=>[...stores.keys()],delete:async(name:string)=>stores.delete(name),open:async(name:string)=>{
      let map=stores.get(name);if(!map){map=new Map();stores.set(name,map);}
      return {keys:async()=>[...map!.keys()].map(url=>({url})),match:async(key:string|{url:string})=>map!.get(typeof key==="string"?key:key.url)?.clone(),put:async(key:string,response:Response)=>{writes++;map!.set(key,response.clone());}};
    }});
    vi.stubGlobal("window",{dispatchEvent:()=>true});
    vi.stubGlobal("location",{origin:"https://example.test"});
    const root=await mkdtemp(join(tmpdir(),"national-import-"));
    const plan=(sourceIds:string[])=>planNationalMapPack(catalog,{schemaVersion:5,requestId:randomUUID(),catalogVersion:catalog.catalogVersion,
      bounds:{west:-8.63,south:41.14,east:-8.61,north:41.16},maximumZoom:14,sourceIds,includeRouting:false,layerIds:[]},randomUUID(),new Date().toISOString(), geography,emptyMapLayers,emptyScanCoverage);
    const packet=OfflineGeologyRegionSchema.parse({schemaVersion:1,contract:'topomare.rockdev.offline-geology.v1',revision:'13',releaseId:null,manifestSha256:null,
      bounds:plan(['ortofotos']).request.bounds,units:[],sheets:[],sourceSnapshots:[]});
    const routeBounds={west:-9.09,south:38.44,east:-9.08,north:38.45},releaseId=randomUUID();
    const packetV2=OfflineLnegRegionSchema.parse({schemaVersion:2,contract:'topomare.rockdev.offline-geology.v2',
      revision:'7',releaseId,manifestSha256:'d'.repeat(64),bounds:routeBounds,observedAt:'2026-09-24T12:00:00Z',features:[],maps:[]});
    const routingBytes=Buffer.from('route');
    const navigation=navigationDatasetFixture();
    const network=authoringNetworkFixture();
    const bundle=async(frozen:NationalMapPackPlan,invalidProvenance=false)=>{
      const paths=[];
      for(const [i,binding] of frozen.files.entries()) {
        if(binding.kind==='NAVIGATION_BUNDLE'){
          const path=join(root,randomUUID()+'.nav');await writeFile(path,navigation.bytes);paths.push(path);continue;
        }
        if(binding.kind==='IMAGERY_PROVENANCE'){
          const mosaic=frozen.files.find(f=>f.kind==='ORTHOPHOTO_MOSAIC')!;
          const tiles=nationalPackTiles(frozen.request.bounds,mosaic.minimumZoom!,mosaic.maximumZoom!)
            .map(coordinate=>({coordinate,sha256:'a'.repeat(64),sources:[]}));
          const proof={schemaVersion:1,contract:'topomare.rockdev.pack-imagery-provenance.v1',policy:frozen.imagery!.policy,
            localPublicationRevision:frozen.imagery!.localPublicationRevision,sourceBindingSha256:binding.sourceSha256,
            tiles:invalidProvenance?tiles.slice(1):tiles};
          const path=join(root,randomUUID()+'.json');await writeFile(path,canonicalJson(proof));paths.push(path);continue;
        }
        if(binding.kind==='APPROACH_NETWORK_MANIFEST'||binding.kind==='APPROACH_NETWORK_SHARD'){
          const path=join(root,randomUUID()+'.json');await writeFile(path,binding.kind==='APPROACH_NETWORK_MANIFEST'?canonicalJson(network.manifest):network.bytes);paths.push(path);continue;}
        if(binding.kind==='GEOLOGY_CONTEXT'){const path=join(root,randomUUID()+'.json');await writeFile(path,canonicalJson(frozen.schemaVersion>=7?packetV2:packet));paths.push(path);continue;}
        if(binding.kind==='ROUTING'){const path=join(root,randomUUID()+'.pbf');await writeFile(path,routingBytes);paths.push(path);continue;}
        if(binding.kind==="GEOGRAPHIC_SEARCH") {
          const path=join(root,`${randomUUID()}-${i}.json`);
          await writeFile(path,canonicalJson({schemaVersion:5,contract:"topomare.rockdev.geographic-search-pack.v5",snapshot:geography,bounds:frozen.request.bounds,entries:[]}));paths.push(path);continue;
        }
        const bytes=Buffer.alloc(256);bytes.write("PMTiles");bytes[7]=3;bytes.writeBigUInt64LE(127n,8);bytes.writeBigUInt64LE(1n,16);
        bytes.writeBigUInt64LE(128n,56);bytes.writeBigUInt64LE(128n,64);bytes[100]=binding.minimumZoom!;bytes[101]=binding.maximumZoom!;
        const path=join(root,`${randomUUID()}-${i}.pmtiles`);await writeFile(path,bytes);paths.push(path);
      }
      const output=join(root,randomUUID());await buildPortableV5(frozen,paths,output,16*1024**2);
      if(!invalidProvenance)await verifyPortableV5(output);else await expect(verifyPortableV5(output)).rejects.toThrow(/provenance/);
      const bytes=await readFile(output);return new File([bytes],`rockdev-portugal-${digest(bytes)}.rockdev-map-pack`);
    };
    try {
      const base=plan(['ortofotos']),context=new TextEncoder().encode(canonicalJson(packet));
      const v6=planNationalMapPack(catalog,{...base.request,schemaVersion:6},randomUUID(),base.createdAt,geography,emptyMapLayers,emptyScanCoverage,{
        revision:'13',releaseId:null,manifestSha256:null,contextSha256:digest(context),contextBytes:context.length,assets:[]});
      expect((await verifyAndMountNationalMapPack(await bundle(v6),catalog)).schemaVersion).toBe(6);
      expect(readOfflineGeology([[-8.62,41.15]])).toMatchObject({geologyRevision:'13',samples:[{status:'MISSING'}]});
      const first=await bundle(plan(["ortofotos"]));await verifyAndMountNationalMapPack(first,catalog);
      expect(()=>readOfflineGeology([[-8.62,41.15]])).toThrow(/no frozen geology/);
      const source=catalog.sources.find(s=>s.sourceId==="ortofotos")!,mounted=portableImagery(source.sourceId,source.sourceVersion);
      expect(mounted?.url).toContain("/portable/");const before=writes;
      const forged=plan(["ortofotos"]);forged.files[0]!.sourceSha256="a".repeat(64);
      await expect(verifyAndMountNationalMapPack(await bundle(forged),catalog)).rejects.toThrow(/approved map data/);
      expect(writes).toBe(before);expect(portableImagery(source.sourceId,source.sourceVersion)).toEqual(mounted);
      const tampered=new Uint8Array(await first.arrayBuffer());tampered[tampered.length-1025]=tampered[tampered.length-1025]!^1;
      await expect(verifyAndMountNationalMapPack(new File([tampered],`rockdev-portugal-${digest(tampered)}.rockdev-map-pack`),catalog)).rejects.toThrow(/digest|padding/);
      expect(writes).toBe(before);
      await verifyAndMountNationalMapPack(await bundle(plan(["portugal-vector"])),catalog);
      expect(portableImagery(source.sourceId,source.sourceVersion)).toBeUndefined();
      const vector=catalog.sources.find(s=>s.sourceId==="portugal-vector")!;
      if(!("archiveUrl" in vector))throw new Error("fixture vector archive absent");
      expect(openPersistentPmtiles(vector.archiveUrl,vector.sourceVersion).source.constructor.name).toBe("PortableBundleSource");
      if(!catalog.trailRoutingGraph||catalog.trailRoutingGraph.contract!=='topomare.rockdev.trail-routing-graph.v1')
        throw new Error('fixture routing graph absent');
      const oldCatalog={...catalog,trailRoutingGraph:{...catalog.trailRoutingGraph,
        archiveSha256:digest(routingBytes),archiveByteSize:routingBytes.length}};
      const {trailRoutingGraph:retiredGraph,...unroutedCatalog}=oldCatalog;
      void retiredGraph;
      const graphFree={...unroutedCatalog,catalogVersion:'graph-free-v8'};
      const layers=MapLayerCatalogSchema.parse({...rasterMapLayers,layers:rasterMapLayers.layers.map(layer=>
        layer.kind==='GEOLOGY'?{...layer,offlineAllowed:true,delivery:'LIVE',maximumZoom:15}:layer)});
      const contextV2=new TextEncoder().encode(canonicalJson(packetV2)),binding={revision:'7',releaseId,
        manifestSha256:packetV2.manifestSha256,contextSha256:digest(contextV2),contextBytes:contextV2.length,assets:[]};
      const request={schemaVersion:7 as const,requestId:randomUUID(),catalogVersion:oldCatalog.catalogVersion,
        bounds:routeBounds,maximumZoom:14,sourceIds:['portugal-vector'],layerIds:['lneg-geological-sheets'],includeRouting:true};
      const v7=planNationalMapPack(oldCatalog,request,randomUUID(),new Date().toISOString(),geography,layers,emptyScanCoverage,binding);
      expect(v7.files.some(file=>file.kind==='ROUTING')).toBe(true);
      const completedV7=await bundle(v7);
      expect((await verifyAndMountNationalMapPack(completedV7,graphFree)).schemaVersion).toBe(7);
      // A completed pack remains readable after unused terrain is retired.
      // Its mounted vector source and coverage must retain their exact pins.
      expect(graphFree.sources.some(source=>source.role==='LIDAR_DEM')).toBe(true);
      const terrainRetired={...graphFree,catalogVersion:'unused-terrain-retired',
        sources:graphFree.sources.filter(source=>source.role!=='LIDAR_DEM'),
        coverage:graphFree.coverage.filter(coverage=>coverage.product!=='DTM'&&coverage.product!=='DSM')};
      expect((await verifyAndMountNationalMapPack(completedV7,terrainRetired)).schemaVersion).toBe(7);
      expect(openPersistentPmtiles(vector.archiveUrl,vector.sourceVersion).source.constructor.name).toBe('PortableBundleSource');
      const legacyWrites=writes;
      for(const incompatible of [
        {...terrainRetired,sources:terrainRetired.sources.filter(source=>source.sourceId!=='portugal-vector')},
        {...terrainRetired,sources:terrainRetired.sources.map(source=>source.sourceId==='portugal-vector'
          ?{...source,sourceVersion:'changed-vector'}:source)},
        {...terrainRetired,coverage:terrainRetired.coverage.map(coverage=>coverage.product==='VECTOR'
          ?{...coverage,stateReason:'Changed source coverage'}:coverage)},
      ]) {
        await expect(verifyAndMountNationalMapPack(completedV7,incompatible)).rejects.toThrow(/saved map sources differ/);
        expect(writes).toBe(legacyWrites);
        expect(openPersistentPmtiles(vector.archiveUrl,vector.sourceVersion).source.constructor.name).toBe('PortableBundleSource');
      }
      expect([...stores.keys()].some(name=>name.includes('routing'))).toBe(false);
      expect([...stores.values()].flatMap(store=>[...store.keys()]).some(url=>url.includes('/routing/'))).toBe(false);
      const {includeRouting:retired,...selection}=request;
      void retired;
      const v8=planNationalMapPack(graphFree,{...selection,schemaVersion:8,requestId:randomUUID(),
        catalogVersion:graphFree.catalogVersion},randomUUID(),new Date().toISOString(),geography,layers,emptyScanCoverage,binding);
      expect(v8.files.every(file=>file.kind!=='ROUTING')).toBe(true);
      const completedV8=await bundle(v8);
      expect((await verifyAndMountNationalMapPack(completedV8,graphFree)).schemaVersion).toBe(8);
      await expect(verifyAndMountNationalMapPack(completedV8,terrainRetired)).rejects.toThrow(/saved map data/);
      const outdoorUpgrade=RockdevMapCatalogV5Schema.parse({...terrainRetired,schemaVersion:5,contract:'topomare.rockdev.map-catalog.v5',trailRoutingGraph:undefined});
      expect((await verifyAndMountNationalMapPack(completedV8,outdoorUpgrade)).schemaVersion).toBe(8);
      const v9=planNationalMapPack(graphFree,{...v8.request,schemaVersion:9,requestId:randomUUID(),savedSectorIds:[]},
        randomUUID(),v8.createdAt,geography,layers,emptyScanCoverage,binding,[network.selection]);
      expect(v9.files.filter(file=>file.kind.startsWith('APPROACH_NETWORK_'))).toHaveLength(2);
      expect(v9.files.every(file=>file.kind!=='ROUTING')).toBe(true);
      expect(v9.request).not.toHaveProperty('includeRouting');
      expect((await verifyAndMountNationalMapPack(await bundle(v9),graphFree)).schemaVersion).toBe(9);
      expect(v9.savedSectorContext).toEqual({workspaceContract:'topomare.rockdev.offline.v13',sectorIds:[]});
      const v10=planNationalMapPack(graphFree,{...v9.request,schemaVersion:10,requestId:randomUUID()},
        randomUUID(),v9.createdAt,geography,layers,emptyScanCoverage,binding,[network.selection]);
      expect(v10.savedSectorContext).toEqual({workspaceContract:'topomare.rockdev.offline.v14',sectorIds:[]});
      expect((await verifyAndMountNationalMapPack(await bundle(v10),graphFree)).schemaVersion).toBe(10);
      const v11Request={...v10.request,schemaVersion:11 as const,requestId:randomUUID(),sourceIds:['portugal-vector','ortofotos'],mapRevision:'7',
        presentation:{basemap:'PLAIN' as const,imageryPolicy:'resolution-first-v1' as const,localPublicationRevision:'7'}};
      const imagery={policy:'resolution-first-v1' as const,localPublicationRevision:'7',publications:[]};
      // Standalone v11 maps do not require unrelated shared-approach features.
      const v11=planNationalMapPack(graphFree,v11Request,randomUUID(),v10.createdAt,geography,layers,emptyScanCoverage,binding,undefined,imagery);
      const licensed=graphFree.coverage.find(source=>source.product==='ORTHOPHOTO')!;
      const onlineOnly={...licensed,sourceId:'online-only-fallback',sourceVersion:'1',resolutionMetres:.1,hosted:[],
        rights:{...licensed.rights,offlineAllowed:false,redistributionAllowed:false}};
      const mixedRights={...graphFree,coverage:[...graphFree.coverage,onlineOnly]};
      const licensedPlan=planNationalMapPack(mixedRights,v11Request,randomUUID(),v10.createdAt,geography,layers,emptyScanCoverage,binding,undefined,imagery);
      expect(licensedPlan.files.find(file=>file.kind==='ORTHOPHOTO_MOSAIC')?.sourceSha256)
        .toBe(v11.files.find(file=>file.kind==='ORTHOPHOTO_MOSAIC')?.sourceSha256);
      expect(()=>planNationalMapPack(mixedRights,{...v10.request,sourceIds:['portugal-vector','ortofotos']},randomUUID(),
        v10.createdAt,geography,layers,emptyScanCoverage,binding,[network.selection])).toThrow(/offline rights/);
      expect(v11.approachNetworks).toBeUndefined();expect(v11.files.filter(f=>f.kind==='IMAGERY_PROVENANCE')).toHaveLength(1);
      expect((await verifyAndMountNationalMapPack(await bundle(v11),graphFree)).schemaVersion).toBe(11);
      const v5=RockdevMapCatalogV5Schema.parse({...graphFree,schemaVersion:5,contract:'topomare.rockdev.map-catalog.v5',
        catalogVersion:'outdoor-navigation-fixture',navigationEnabled:true,navigationDatasets:[navigation.dataset]});
      const v12=planNationalMapPack(v5,{...v11Request,schemaVersion:12,requestId:randomUUID(),catalogVersion:v5.catalogVersion,
        navigationDatasetId:navigation.dataset.datasetId},randomUUID(),v10.createdAt,geography,layers,emptyScanCoverage,binding,undefined,imagery);
      const completedV12=await bundle(v12);
      expect((await verifyAndMountNationalMapPack(completedV12,v5)).navigation?.datasetId).toBe(navigation.dataset.datasetId);
      expect(installNavigationDataset).toHaveBeenCalledTimes(1);
      expect(()=>NationalMapPackPlanSchema.parse({...v12,navigationDataset:undefined})).toThrow();
      expect(()=>NationalMapPackPlanSchema.parse({...v12,navigationDataset:{...navigation.dataset,engineVersion:'unreviewed'}})).toThrow();
      expect(()=>NationalMapPackPlanSchema.parse({...v12,files:v12.files.filter(file=>file.kind!=='NAVIGATION_BUNDLE')})).toThrow();
      const changedNavigation={...v5,navigationDatasets:[{...navigation.dataset,engineVersion:'unreviewed'}]};
      await expect(verifyAndMountNationalMapPack(completedV12,changedNavigation)).rejects.toThrow(/saved map sources|approved map data|saved map data/);
      expect(installNavigationDataset).toHaveBeenCalledTimes(1);
      const priorWrites=writes;
      await expect(verifyAndMountNationalMapPack(await bundle(v11,true),graphFree)).rejects.toThrow(/provenance/);
      expect(writes).toBe(priorWrites);
      expect(()=>NationalMapPackRequestSchema.parse({...v11Request,mapRevision:'8'})).toThrow();
      expect(()=>planNationalMapPack(graphFree,{...v11Request,presentation:{...v11Request.presentation,basemap:'TOPOGRAPHIC'}},
        randomUUID(),v10.createdAt,geography,layers,emptyScanCoverage,binding,undefined,imagery)).toThrow(/basemap assets/);
      const mosaic=v11.files.find(f=>f.kind==='ORTHOPHOTO_MOSAIC')!;
      const proof={schemaVersion:1,contract:'topomare.rockdev.pack-imagery-provenance.v1',policy:imagery.policy,
        localPublicationRevision:'7',sourceBindingSha256:mosaic.sourceSha256,
        tiles:nationalPackTiles(v11.request.bounds,mosaic.minimumZoom!,mosaic.maximumZoom!).map(coordinate=>({coordinate,sha256:'a'.repeat(64),sources:[]}))};
      expect(assertPackImageryProvenance(proof,v11)).toEqual(proof);
      expect(()=>assertPackImageryProvenance({...proof,tiles:proof.tiles.map(tile=>({...tile,sources:[{origin:'CATALOG',
        sourceId:onlineOnly.sourceId,sourceVersion:onlineOnly.sourceVersion}]}))},licensedPlan)).toThrow(/unbound/);
      expect(()=>assertPackImageryProvenance({...proof,localPublicationRevision:'8'},v11)).toThrow(/frozen plan/);
      expect(()=>assertPackImageryProvenance({...proof,tiles:proof.tiles.map(tile=>({...tile,sources:[{origin:'PUBLISHED_LOCAL',sourceId:'unbound',sourceVersion:'1'}]}))},v11)).toThrow(/unbound/);
      expect(savedApproachNetwork(network.selection.binding.manifestSha256)).toEqual(network.manifest);
      const snapped=await runApproachWorker({requestId:randomUUID(),network:network.selection.binding,
        manifest:network.manifest,anchors:network.shard.edges[0]!.coordinates,radiusMetres:25},
        [{shardId:network.shard.shardId,blob:requireSavedApproachShard(network.selection.binding.manifestSha256,network.shard.shardId)}]);
      if(snapped.section.mode!=='FOLLOW')throw Error('Expected OSM-only match');
      expect(snapped.section.steps[0]?.edgeId).toBe('osm-way-123-0-1');
      // Switching maps keeps saved releases available for queued authoring work.
      await verifyAndMountNationalMapPack(await bundle(v8),graphFree);
      expect(savedApproachNetwork(network.selection.binding.manifestSha256)).toEqual(network.manifest);
    } finally {await rm(root,{recursive:true,force:true});}
  },20_000);
});

import {OfflineGeologyBindingSchema,type OfflineGeologyBinding} from './geology-offline.js';
import {MapLayerCatalogSchema,type MapLayerCatalog} from "./rockdev-map-layers.js";
import {DiscoveryScanCoverageSchema,type DiscoveryScanCoverage} from "./rockdev-discovery-progress.js";
import { z } from "zod";
import { IsoDateTimeSchema, NonEmptyIdentifierSchema, Sha256Schema, UuidSchema } from "./common.js";
import { boundsIntersect, polygonBounds } from "./national-geography.js";
import { RockdevMapCatalogV4Schema, type RockdevMapCatalogV4 } from "./rockdev-map.js";
import { GeographicSearchSnapshotSchema, type GeographicSearchSnapshot } from "./rockdev-search.js";

export const NationalPackBoundsSchema = z.object({
  west: z.number().min(-31.7).max(-5.8), east: z.number().min(-31.7).max(-5.8),
  south: z.number().min(29).max(42.5), north: z.number().min(29).max(42.5),
}).strict().refine(b => b.west < b.east && b.south < b.north &&
  (b.east-b.west)*(b.north-b.south)*12392*Math.cos((b.north+b.south)*Math.PI/360) <= 500,
"Choose a map extent no larger than 500 square kilometres");

export const NationalMapPackRequestSchema = z.object({
  schemaVersion: z.union([z.literal(5),z.literal(6),z.literal(7),z.literal(8)]), requestId: UuidSchema, catalogVersion: NonEmptyIdentifierSchema,
  bounds: NationalPackBoundsSchema, maximumZoom: z.number().int().min(8).max(19),
  sourceIds: z.array(NonEmptyIdentifierSchema).min(1).max(8), includeRouting: z.boolean().optional(),
  layerIds:z.array(z.string().regex(/^[a-z][a-z0-9-]{0,79}$/u)).max(7),
  mapRevision:z.string().regex(/^[0-9]{1,18}$/u).optional(), sourceSha256:Sha256Schema.optional(),
}).strict().refine(r => new Set(r.sourceIds).size === r.sourceIds.length && new Set(r.layerIds).size===r.layerIds.length &&
  (r.schemaVersion<7||r.layerIds.includes('lneg-geological-sheets')) &&
  (r.schemaVersion===8 ? r.includeRouting===undefined : typeof r.includeRouting==='boolean'), "Map sources must be unique and recent packs must include geology");
export type NationalMapPackRequest = z.infer<typeof NationalMapPackRequestSchema>;

export const NationalMapPackFilePlanSchema = z.object({
  layerId:z.string().max(80).optional(),
  sourceId: NonEmptyIdentifierSchema, sourceVersion: NonEmptyIdentifierSchema,
  kind: z.enum(["PMTILES", "ORTHOPHOTO_MOSAIC", "ROUTING", "GEOGRAPHIC_SEARCH", "DERIVED_RASTER", "DERIVED_VALUES", "GEOLOGY_CONTEXT", "GEOLOGY_ASSET", "GEOLOGY_USAGE"]),
  path: z.string().regex(/^(maps\/\d{1,2}\.pmtiles|layers\/\d{1,2}\.pmtiles|routing\/\d{1,2}\.pbf|search\/places\.json|geology\/context\.json|geology\/usage\.pmtiles|geology\/[a-f0-9]{64})$/u),
  sourceSha256: Sha256Schema, sourceByteSize: z.number().int().positive().safe().nullable(),
  minimumZoom: z.number().int().min(0).max(19).nullable(),
  maximumZoom: z.number().int().min(0).max(19).nullable(),
  plannedTiles: z.number().int().min(0).max(20_000),
}).strict();
export const NationalMapPackPlanSchema = z.object({
  schemaVersion: z.union([z.literal(5),z.literal(6),z.literal(7),z.literal(8)]), contract: z.enum(["topomare.rockdev.map-pack-plan.v5","topomare.rockdev.map-pack-plan.v6","topomare.rockdev.map-pack-plan.v7","topomare.rockdev.map-pack-plan.v8"]),
  packId: UuidSchema, request: NationalMapPackRequestSchema, catalog: RockdevMapCatalogV4Schema,
  geographicSearch: GeographicSearchSnapshotSchema,
  mapLayers:MapLayerCatalogSchema,scanCoverage:DiscoveryScanCoverageSchema,geology:OfflineGeologyBindingSchema.optional(),
  createdAt: IsoDateTimeSchema, files: z.array(NationalMapPackFilePlanSchema).min(2).max(384),
}).strict().superRefine((p,ctx) => {
  if(p.schemaVersion!==p.request.schemaVersion||p.contract!==`topomare.rockdev.map-pack-plan.v${p.schemaVersion}`||
    (p.schemaVersion>=6)!==Boolean(p.geology))ctx.addIssue({code:'custom',message:'Map pack version must bind its frozen geology context'});
  if(p.schemaVersion===8&&(p.files.some(f=>f.kind==='ROUTING')||p.catalog.trailRoutingGraph!==undefined))
    ctx.addIssue({code:'custom',message:'Version 8 has no routing graph or files'});
  if(p.schemaVersion===5&&p.files.some(f=>f.kind==='GEOLOGY_CONTEXT'||f.kind==='GEOLOGY_ASSET'))ctx.addIssue({code:'custom',message:'Geology files require map pack v6'});
  if(p.schemaVersion===5&&p.files.length>128)ctx.addIssue({code:'custom',message:'Version 5 map packs allow at most 128 files'});
  const usage=p.files.filter(f=>f.kind==='GEOLOGY_USAGE');
  if(p.schemaVersion>=7?(usage.length!==1||usage[0]?.path!=='geology/usage.pmtiles'||usage[0]?.sourceSha256!==p.geology?.contextSha256):usage.length!==0)
    ctx.addIssue({code:'custom',message:'Recent packs require one frozen geological map usage archive'});
  if(p.geology){
    const contexts=p.files.filter(f=>f.kind==='GEOLOGY_CONTEXT'),assets=p.files.filter(f=>f.kind==='GEOLOGY_ASSET');
    if(contexts.length!==1||contexts[0]?.sourceSha256!==p.geology.contextSha256||contexts[0]?.sourceByteSize!==p.geology.contextBytes||assets.length!==p.geology.assets.length||
      p.geology.assets.some(a=>!assets.some(f=>f.sourceSha256===a.sha256&&f.sourceByteSize===a.byteSize)))ctx.addIssue({code:'custom',message:'Offline geology files differ from the frozen release'});
  }
  if(p.request.mapRevision!==undefined&&p.request.mapRevision!==p.mapLayers.revision)
    ctx.addIssue({code:"custom",message:"The downloaded rasters must use the requested map revision"});
  for(const id of p.request.layerIds){
    const layer=p.mapLayers.layers.find(l=>l.id===id);
    if(!layer||(layer.kind!=='GEOLOGY'&&layer.revision!==p.mapLayers.revision)||layer.sourcesTruncated||
      (p.request.sourceSha256!==undefined&&layer.cells.some(cell=>cell.sourceSha256!==p.request.sourceSha256)))
      ctx.addIssue({code:"custom",message:"The downloaded raster source differs from the frozen selection"});
  }
  if(p.request.catalogVersion!==p.catalog.catalogVersion || new Set(p.files.map(f=>f.path)).size!==p.files.length ||
    new Set(p.files.map(f=>f.sourceId)).size!==p.files.length || p.files.reduce((n,f)=>n+f.plannedTiles,0)>20_000 ||
    p.files.filter(f=>f.kind==="ROUTING").reduce((n,f)=>n+(f.sourceByteSize??0),0)>67_108_864) {
    ctx.addIssue({code:"custom",message:"Map-pack plan exceeds its bound or contains conflicting source bindings"});
  }
  const geographic = p.files.filter(file => file.kind === "GEOGRAPHIC_SEARCH");
  if (geographic.length !== 1 || geographic[0]?.path !== "search/places.json" ||
      geographic[0].sourceVersion !== p.geographicSearch.snapshotId || geographic[0].sourceSha256 !== p.geographicSearch.sourceSha256 ||
      p.geographicSearch.license !== "ODbL-1.0")
    ctx.addIssue({code:"custom",message:"Offline geographic search requires its immutable ODbL source snapshot"});
});
export type NationalMapPackPlan = z.infer<typeof NationalMapPackPlanSchema>;

export const NationalMapPackManifestSchema = z.object({
  schemaVersion: z.union([z.literal(5),z.literal(6),z.literal(7),z.literal(8)]), contract: z.enum(["topomare.rockdev.map-pack.v5","topomare.rockdev.map-pack.v6","topomare.rockdev.map-pack.v7","topomare.rockdev.map-pack.v8"]),
  plan: NationalMapPackPlanSchema, planSha256: Sha256Schema,
  files: z.array(NationalMapPackFilePlanSchema.extend({
    sha256: Sha256Schema, byteSize: z.number().int().positive().max(8_589_934_592),
  }).strict()).min(2).max(384),
  manifestSha256: Sha256Schema,
}).strict().superRefine((m,ctx) => {
  if(m.schemaVersion!==m.plan.schemaVersion||m.contract!==`topomare.rockdev.map-pack.v${m.schemaVersion}`)
    ctx.addIssue({code:'custom',message:'Manifest and plan versions must agree'});
  if(m.files.length!==m.plan.files.length || m.files.reduce((n,f)=>n+f.byteSize,0)>17_179_869_184) {
    ctx.addIssue({code:"custom",message:"Map-pack files do not match the bounded plan"});
  }
  m.files.forEach((file,index)=>{
    const expected=m.plan.files[index];
    if(!expected || Object.keys(expected).some(key=>file[key as keyof typeof expected]!==expected[key as keyof typeof expected])) {
      ctx.addIssue({code:"custom",path:["files",index],message:"Map-pack source identity differs from the frozen plan"});
    }
  });
});
export type NationalMapPackManifest = z.infer<typeof NationalMapPackManifestSchema>;
export const NationalMapPackStatusSchema = z.object({
  schemaVersion: z.union([z.literal(5),z.literal(6),z.literal(7),z.literal(8)]), packId: UuidSchema, requestId: UuidSchema,
  replannedFromPackId: UuidSchema.optional(),
  state: z.enum(["QUEUED","BUILDING","READY","FAILED","EXPIRED"]),
  catalogVersion: NonEmptyIdentifierSchema, bounds: NationalPackBoundsSchema,
  completedFiles: z.number().int().min(0).max(384), totalFiles: z.number().int().min(2).max(384),
  requestedAt: IsoDateTimeSchema, expiresAt: IsoDateTimeSchema.nullable(),
  fileName: z.string().regex(/^rockdev-portugal-[a-f0-9]{64}\.rockdev-map-pack$/u).nullable(),
  sha256: Sha256Schema.nullable(), byteSize: z.number().int().min(0).max(17_179_869_184),
  failureCode: z.string().regex(/^[a-z][a-z0-9_]{0,119}$/u).nullable(),
}).strict().superRefine((p,ctx)=>{
  if(p.state==="READY" && (!p.fileName||!p.sha256||!p.fileName.includes(p.sha256)||!p.expiresAt||p.byteSize===0))
    ctx.addIssue({code:"custom",message:"Ready packs require a complete immutable file binding"});
});
export type NationalMapPackStatus = z.infer<typeof NationalMapPackStatusSchema>;

/** Bound before allocating. Half-open tile ranges prevent duplicate edge rows. */
export function nationalPackTiles(bounds: z.infer<typeof NationalPackBoundsSchema>, minimumZoom: number, maximumZoom: number): [number,number,number][] {
  const tiles:[number,number,number][]=[];
  const row=(lat:number,z:number)=>(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z;
  for(let z=minimumZoom;z<=maximumZoom;z++) {
    const x0=Math.floor((bounds.west+180)/360*2**z),x1=Math.ceil((bounds.east+180)/360*2**z)-1;
    const y0=Math.floor(row(bounds.north,z)),y1=Math.ceil(row(bounds.south,z))-1;
    if(tiles.length+(x1-x0+1)*(y1-y0+1)>20_000)throw new Error("Choose a smaller extent or lower offline zoom (20,000 tiles maximum)");
    for(let x=x0;x<=x1;x++)for(let y=y0;y<=y1;y++)tiles.push([z,x,y]);
  }
  return tiles;
}

export function createNationalMapPackPlan(catalog: RockdevMapCatalogV4, input: NationalMapPackRequest, packId: string, createdAt: string, coverageDigest: (coverage: unknown) => string, geographicSearch: GeographicSearchSnapshot,mapLayers:MapLayerCatalog,scanCoverage:DiscoveryScanCoverage,geology?:OfflineGeologyBinding): NationalMapPackPlan {
  const request = NationalMapPackRequestSchema.parse(input);
  if (request.catalogVersion !== catalog.catalogVersion) throw new Error("Refresh the map before requesting this download");
  const b = request.bounds, bounds:[number,number,number,number] = [b.west,b.south,b.east,b.north];
  if (!polygonBounds(catalog.territory).some(p => boundsIntersect(p,bounds))) throw new Error("The selection is outside Portugal");
  const files: NationalMapPackPlan["files"] = [];
  const annotations = catalog.sources.find(source => source.kind === "VECTOR_PMTILES" && source.role === "VECTOR_BASEMAP" && source.vectorSchema === "PROTOMAPS");
  if (!annotations) throw new Error("Place names and POIs are unavailable for this map download");
  const sourceIds = [...new Set([...request.sourceIds, annotations.sourceId])];
  for (const [index,sourceId] of sourceIds.entries()) {
    const source = catalog.sources.find(s => s.sourceId === sourceId);
    if (!source) throw new Error("The selected map source is unavailable");
    const minimumZoom = Math.min(19,source.minimumZoom), maximumZoom = Math.min(request.maximumZoom,source.maximumZoom);
    if (minimumZoom>maximumZoom) throw new Error(`${source.title} is unavailable at the selected zoom`);
    const common = { sourceId, sourceVersion: source.sourceVersion, path: `maps/${index}.pmtiles`,
      minimumZoom, maximumZoom, plannedTiles: nationalPackTiles(b,minimumZoom,maximumZoom).length };
    if (source.kind === "XYZ_RASTER" && "mosaic" in source && source.mosaic) {
      const coverage = catalog.coverage.filter(s=>s.product==="ORTHOPHOTO" && polygonBounds(s.coverage).some(p=>boundsIntersect(p,bounds)));
      if (!coverage.length) throw new Error("No verified orthophoto coverage is available for this selection");
      if (coverage.some(s => s.state!=="READY" || !s.rights.offlineAllowed || !s.rights.redistributionAllowed)) {
        throw new Error("Ortofotos cannot be downloaded for this selection: source access or offline rights are unverified");
      }
      files.push({ ...common, kind: "ORTHOPHOTO_MOSAIC", sourceSha256: coverageDigest(coverage), sourceByteSize: null });
    } else {
      if (!("archiveUrl" in source) || !source.rights.offlineAllowed || !source.rights.redistributionAllowed)
        throw new Error(`${source.title} does not permit offline map downloads`);
      if (!polygonBounds(source.coverage).some(p => boundsIntersect(p,bounds))) throw new Error(`${source.title} does not cover this selection`);
      files.push({ ...common, kind: "PMTILES", sourceSha256: source.archiveSha256, sourceByteSize: source.archiveByteSize });
    }
  }
  if (request.schemaVersion<8 && request.includeRouting) {
    const graph = catalog.trailRoutingGraph;
    if (!graph) throw new Error("Trail routing data is unavailable");
    const shards = graph.contract === "topomare.rockdev.trail-routing-graph.v2"
      ? graph.shards : [{ ...graph, shardId: "arrabida-trail-routing" }];
    // A small margin keeps complete ways and nearby snap nodes across selection edges.
    const routingBounds:[number,number,number,number]=[b.west-.01,b.south-.01,b.east+.01,b.north+.01];
    const selected = shards.filter(s=>polygonBounds(s.coverage).some(p=>boundsIntersect(p,routingBounds)));
    if (!selected.length || selected.length>48) throw new Error("Choose a smaller selection with available trail routing");
    for (const [index,shard] of selected.entries()) files.push({
      sourceId: shard.shardId, sourceVersion: shard.graphVersion, kind: "ROUTING", path: `routing/${index}.pbf`,
      sourceSha256: shard.archiveSha256, sourceByteSize: shard.archiveByteSize,
      minimumZoom: null, maximumZoom: null, plannedTiles: 0,
    });
  }
  for(const id of request.layerIds){
    const layer=mapLayers.layers.find(l=>l.id===id);
    if((layer?.kind==='GEOLOGY'&&(request.schemaVersion<6||layer.revision!==geology?.revision))||!layer||layer.availability!=='READY'||
      (layer.delivery!=='IMMUTABLE'&&!(request.schemaVersion>=7&&layer.kind==='GEOLOGY'))||!layer.offlineAllowed)
      throw Error('Selected raster is not available as a frozen offline layer');
    if(layer.sourcesTruncated)throw Error('Choose a smaller area to freeze complete raster provenance');
    const minimumZoom=layer.minimumZoom,maximumZoom=Math.min(request.maximumZoom,layer.maximumZoom);
    if(minimumZoom>maximumZoom)throw Error(`${layer.title} requires a higher offline zoom`);
    for(const values of (layer.valueTiles?[false,true]:[false]))files.push({sourceId:`${id}-${values?'values':'display'}`,layerId:id,
      sourceVersion:layer.revision,kind:values?'DERIVED_VALUES':'DERIVED_RASTER',path:`layers/${files.filter(f=>f.layerId).length}.pmtiles`,
      sourceSha256:coverageDigest(layer),sourceByteSize:null,minimumZoom,maximumZoom,plannedTiles:nationalPackTiles(b,minimumZoom,maximumZoom).length});
  }
  if(request.schemaVersion>=7&&geology){
    const layer=mapLayers.layers.find(l=>l.id==='lneg-geological-sheets')!;
    const minimumZoom=layer.minimumZoom,maximumZoom=Math.min(request.maximumZoom,layer.maximumZoom);
    files.push({sourceId:'geology-usage',sourceVersion:geology.revision,layerId:layer.id,kind:'GEOLOGY_USAGE',path:'geology/usage.pmtiles',
      sourceSha256:geology.contextSha256,sourceByteSize:null,minimumZoom,maximumZoom,
      plannedTiles:nationalPackTiles(b,minimumZoom,maximumZoom).length});
  }
  files.push({ sourceId: "geographic-search", sourceVersion: geographicSearch.snapshotId, kind: "GEOGRAPHIC_SEARCH",
    path: "search/places.json", sourceSha256: geographicSearch.sourceSha256, sourceByteSize: null,
    minimumZoom: null, maximumZoom: null, plannedTiles: 0 });
  if(geology){
    files.push({sourceId:'geology-context',sourceVersion:geology.revision,kind:'GEOLOGY_CONTEXT',path:'geology/context.json',
      sourceSha256:geology.contextSha256,sourceByteSize:geology.contextBytes,minimumZoom:null,maximumZoom:null,plannedTiles:0});
    for(const artifact of geology.assets)files.push({sourceId:`geology-${artifact.sha256}`,sourceVersion:geology.revision,
      kind:'GEOLOGY_ASSET',path:`geology/${artifact.sha256}`,sourceSha256:artifact.sha256,sourceByteSize:artifact.byteSize,
      minimumZoom:null,maximumZoom:null,plannedTiles:0});
  }
  return NationalMapPackPlanSchema.parse({ schemaVersion: request.schemaVersion, contract: `topomare.rockdev.map-pack-plan.v${request.schemaVersion}`,
    packId, request, catalog, geographicSearch,mapLayers,scanCoverage,...(geology?{geology}:{}), createdAt, files });
}

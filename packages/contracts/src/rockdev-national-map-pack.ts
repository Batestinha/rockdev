import {NavigationDatasetSchema} from './rockdev-navigation.js';
import {OfflineGeologyBindingSchema,type OfflineGeologyBinding} from './geology-offline.js';
import {MapLayerCatalogSchema,type MapLayerCatalog} from "./rockdev-map-layers.js";
import {DiscoveryScanCoverageSchema,type DiscoveryScanCoverage} from "./rockdev-discovery-progress.js";
import { z } from "zod";
import {NationalPackApproachNetworkSchema,NationalPackSavedSectorContextSchema,type NationalPackApproachNetwork} from './rockdev-map-pack-network.js';
import { IsoDateTimeSchema, NonEmptyIdentifierSchema, Sha256Schema, UuidSchema } from "./common.js";
import { boundsIntersect, polygonBounds } from "./national-geography.js";
import { RockdevNationalMapCatalogSchema, type RockdevNationalMapCatalog } from "./rockdev-map.js";
import { GeographicSearchSnapshotSchema, type GeographicSearchSnapshot } from "./rockdev-search.js";
import {FrozenPackImagerySchema,NationalPackPresentationSchema,PackImageryProvenanceSchema,type FrozenPackImagery} from './rockdev-pack-imagery.js';

export const NationalPackBoundsSchema = z.object({
  west: z.number().min(-180).max(180), east: z.number().min(-180).max(180),
  south: z.number().min(-85.05112878).max(85.05112878), north: z.number().min(-85.05112878).max(85.05112878),
}).strict().refine(b => b.west < b.east && b.south < b.north &&
  (b.east-b.west)*(b.north-b.south)*12392*Math.cos((b.north+b.south)*Math.PI/360) <= 500,
"Choose a map extent no larger than 500 square kilometres");

export const NationalMapPackRequestSchema = z.object({
  schemaVersion: z.union([z.literal(5),z.literal(6),z.literal(7),z.literal(8),z.literal(9),z.literal(10),z.literal(11),z.literal(12),z.literal(13)]), requestId: UuidSchema, catalogVersion: NonEmptyIdentifierSchema,
  navigationDatasetId:NonEmptyIdentifierSchema.optional(),
  presentation:NationalPackPresentationSchema.optional(),
  savedSectorIds:z.array(UuidSchema).max(128).optional(),
  bounds: NationalPackBoundsSchema, maximumZoom: z.number().int().min(8).max(19),
  sourceIds: z.array(NonEmptyIdentifierSchema).min(1).max(12), includeRouting: z.boolean().optional(),
  layerIds:z.array(z.string().regex(/^[a-z][a-z0-9-]{0,79}$/u)).max(7),
  mapRevision:z.string().regex(/^[0-9]{1,18}$/u).optional(), sourceSha256:Sha256Schema.optional(),
}).strict().refine(r => new Set(r.sourceIds).size === r.sourceIds.length && new Set(r.layerIds).size===r.layerIds.length &&
  (r.schemaVersion>=13||r.sourceIds.length<=8)&&
  (r.schemaVersion>=12||r.navigationDatasetId===undefined)&&
  (r.schemaVersion<7||r.layerIds.includes('lneg-geological-sheets')) &&
  (r.schemaVersion>=8 ? r.includeRouting===undefined : typeof r.includeRouting==='boolean')&&
  (r.schemaVersion>=11?Boolean(r.presentation)&&r.presentation?.localPublicationRevision===r.mapRevision:r.presentation===undefined)&&
  (r.schemaVersion>=9?r.savedSectorIds!==undefined&&new Set(r.savedSectorIds).size===r.savedSectorIds.length:r.savedSectorIds===undefined), "Map sources must be unique and recent packs must include geology");
export type NationalMapPackRequest = z.infer<typeof NationalMapPackRequestSchema>;

export const NationalMapPackFilePlanSchema = z.object({
  layerId:z.string().max(80).optional(),
  sourceId: NonEmptyIdentifierSchema, sourceVersion: NonEmptyIdentifierSchema,
  kind: z.enum(["AUTHORITY_ROUTE_EVIDENCE", "NAVIGATION_BUNDLE", "PMTILES", "ORTHOPHOTO_MOSAIC", "IMAGERY_PROVENANCE", "ROUTING", "GEOGRAPHIC_SEARCH", "DERIVED_RASTER", "DERIVED_VALUES", "GEOLOGY_CONTEXT", "GEOLOGY_ASSET", "GEOLOGY_USAGE",'APPROACH_NETWORK_MANIFEST','APPROACH_NETWORK_SHARD']),
  path: z.string().regex(/^(authority-routes\/[a-f0-9]{64}\.zip|navigation\/data\.nav|maps\/\d{1,2}\.pmtiles|imagery\/provenance\.json|layers\/\d{1,2}\.pmtiles|routing\/\d{1,2}\.pbf|search\/places\.json|geology\/context\.json|geology\/usage\.pmtiles|geology\/[a-f0-9]{64}|approach-network\/[a-f0-9]{64}\.json)$/u),
  sourceSha256: Sha256Schema, sourceByteSize: z.number().int().positive().safe().nullable(),
  minimumZoom: z.number().int().min(0).max(19).nullable(),
  maximumZoom: z.number().int().min(0).max(19).nullable(),
  plannedTiles: z.number().int().min(0).max(20_000),
}).strict();
export const NationalMapPackPlanSchema = z.object({
  schemaVersion: z.union([z.literal(5),z.literal(6),z.literal(7),z.literal(8),z.literal(9),z.literal(10),z.literal(11),z.literal(12),z.literal(13)]), contract: z.enum(["topomare.rockdev.map-pack-plan.v5","topomare.rockdev.map-pack-plan.v6","topomare.rockdev.map-pack-plan.v7","topomare.rockdev.map-pack-plan.v8","topomare.rockdev.map-pack-plan.v9","topomare.rockdev.map-pack-plan.v10","topomare.rockdev.map-pack-plan.v11","topomare.rockdev.map-pack-plan.v12","topomare.rockdev.map-pack-plan.v13"]),
  navigationDataset:NavigationDatasetSchema.optional(),
  imagery:FrozenPackImagerySchema.optional(),
  approachNetworks:z.array(NationalPackApproachNetworkSchema).min(1).max(128).optional(),
  savedSectorContext:NationalPackSavedSectorContextSchema.optional(),
  packId: UuidSchema, request: NationalMapPackRequestSchema, catalog: RockdevNationalMapCatalogSchema,
  geographicSearch: GeographicSearchSnapshotSchema,
  mapLayers:MapLayerCatalogSchema,scanCoverage:DiscoveryScanCoverageSchema,geology:OfflineGeologyBindingSchema.optional(),
  createdAt: IsoDateTimeSchema, files: z.array(NationalMapPackFilePlanSchema).min(2).max(384),
}).strict().superRefine((p,ctx) => {
  const navigationFiles=p.files.filter(file=>file.kind==='NAVIGATION_BUNDLE');
  if(p.schemaVersion<12&&(p.navigationDataset!==undefined||navigationFiles.length||p.catalog.schemaVersion!==4))
    ctx.addIssue({code:'custom',message:'Outdoor catalogs and navigation bundles require pack v12'});
  if(p.schemaVersion>=12){
    if(p.catalog.schemaVersion!==(p.schemaVersion===12?5:6))ctx.addIssue({code:'custom',message:'Pack version must bind its corresponding catalog'});
    const dataset=p.navigationDataset;
    if(Boolean(dataset)!==Boolean(p.request.navigationDatasetId)||navigationFiles.length!==(dataset?1:0))ctx.addIssue({code:'custom',message:'Navigation readiness requires its complete frozen bundle'});
    if(dataset){const file=navigationFiles[0],b=p.request.bounds,c=dataset.coverage;
      if(dataset.datasetId!==p.request.navigationDatasetId||b.west<c.west||b.east>c.east||b.south<c.south||b.north>c.north||
        file?.sourceSha256!==dataset.bundle.sha256||file.sourceByteSize!==dataset.bundle.byteSize||file.path!=='navigation/data.nav'||
        file.sourceId!=='navigation:'+dataset.datasetId||file.sourceVersion!==dataset.datasetId||
        p.catalog.schemaVersion!==5&&p.catalog.schemaVersion!==6||JSON.stringify(p.catalog.navigationDatasets.find(d=>d.datasetId===dataset.datasetId))!==JSON.stringify(dataset))
        ctx.addIssue({code:'custom',message:'Navigation bundle must match the selected coverage and catalog'});
    }
  }
  const routeEvidence=p.files.filter(f=>f.kind==='AUTHORITY_ROUTE_EVIDENCE');
  const routeSources=p.catalog.sources.filter(s=>s.role==='AUTHORITY_ROUTES'&&p.files.some(f=>f.sourceId===s.sourceId&&f.kind==='PMTILES'));
  if(p.schemaVersion<13&&(routeSources.length||routeEvidence.length))ctx.addIssue({code:'custom',message:'Authority routes require pack v13'});
  if(routeEvidence.length!==routeSources.length||routeSources.some(s=>s.role==='AUTHORITY_ROUTES'&&!routeEvidence.some(f=>
    f.sourceId===s.sourceId+':evidence'&&f.sourceVersion===s.sourceVersion&&f.sourceSha256===s.authorityRouteSnapshot.evidence.sha256&&
    f.sourceByteSize===s.authorityRouteSnapshot.evidence.byteSize&&f.path===`authority-routes/${s.authorityRouteSnapshot.evidence.sha256}.zip`)))
    ctx.addIssue({code:'custom',message:'Authority routes require their exact retained evidence'});
  const provenance=p.files.filter(f=>f.kind==='IMAGERY_PROVENANCE'),mosaics=p.files.filter(f=>f.kind==='ORTHOPHOTO_MOSAIC');
  if(p.schemaVersion>=11){
    if(!p.imagery||p.imagery.localPublicationRevision!==p.request.presentation?.localPublicationRevision||
      p.imagery.policy!==p.request.presentation?.imageryPolicy||p.mapLayers.revision!==p.imagery.localPublicationRevision||
      provenance.length!==mosaics.length||provenance.some(f=>f.path!=='imagery/provenance.json'||f.sourceSha256!==mosaics[0]?.sourceSha256))
      ctx.addIssue({code:'custom',message:'Pack v11 requires the frozen imagery policy, local revision and resolved tile provenance'});
    const topographic=['dgt-mainland-topographic-terrain','dgt-mainland-topographic-contours'];
    if(p.request.presentation?.basemap==='TOPOGRAPHIC'&&topographic.some(id=>!p.files.some(f=>f.sourceId===id&&f.kind==='PMTILES'))||
      p.request.presentation?.basemap==='PLAIN'&&topographic.some(id=>p.files.some(f=>f.sourceId===id)))
      ctx.addIssue({code:'custom',message:'Downloaded basemap assets must match the selected presentation'});
  }else if(p.imagery!==undefined||provenance.length)ctx.addIssue({code:'custom',message:'Resolved imagery provenance requires pack v11'});
  if(p.schemaVersion!==p.request.schemaVersion||p.contract!==`topomare.rockdev.map-pack-plan.v${p.schemaVersion}`||
    (p.schemaVersion>=6)!==Boolean(p.geology))ctx.addIssue({code:'custom',message:'Map pack version must bind its frozen geology context'});
  if(p.schemaVersion>=8&&(p.files.some(f=>f.kind==='ROUTING')||p.catalog.trailRoutingGraph!==undefined))
    ctx.addIssue({code:'custom',message:'Recent packs have no navigation routing graph or files'});
  const networkFiles=p.files.filter(f=>f.kind==='APPROACH_NETWORK_MANIFEST'||f.kind==='APPROACH_NETWORK_SHARD');
  if(p.schemaVersion<9&&(p.approachNetworks!==undefined||p.savedSectorContext!==undefined||networkFiles.length))
    ctx.addIssue({code:'custom',message:'Authoring networks and shared Sector context require map-pack v9 or later'});
  if(p.schemaVersion>=9){
    const networks=p.approachNetworks??[];
    const needsNetwork=p.schemaVersion<11||(p.request.savedSectorIds?.length??0)>0||p.approachNetworks!==undefined;
    if(!p.savedSectorContext||JSON.stringify(p.savedSectorContext.sectorIds)!==JSON.stringify(p.request.savedSectorIds)||
      p.savedSectorContext.workspaceContract!==(p.schemaVersion===9?'topomare.rockdev.offline.v13':'topomare.rockdev.offline.v14')||
      needsNetwork&&networks.filter(n=>n.role==='CURRENT').length!==1||new Set(networks.map(n=>n.binding.releaseId)).size!==networks.length)
      ctx.addIssue({code:'custom',message:'Recent packs require one current network and their versioned saved Sector workspace context'});
    const expected=networks.flatMap(n=>[{sha256:n.binding.manifestSha256,byteSize:null,kind:'APPROACH_NETWORK_MANIFEST',sourceVersion:n.binding.releaseId},
      ...n.shardIds.map(id=>{const s=n.manifest.shards.find(s=>s.shardId===id)!;return {sha256:s.sha256,byteSize:s.byteSize,kind:'APPROACH_NETWORK_SHARD',sourceVersion:n.binding.releaseId};})]);
    if(expected.length!==networkFiles.length||expected.length>384||networks.reduce((sum,n)=>sum+n.shardIds.length,0)>256||
      networkFiles.reduce((sum,f)=>sum+(f.sourceByteSize??0),0)>67_108_864||expected.some(e=>!networkFiles.some(f=>f.sourceSha256===e.sha256&&
        (e.byteSize===null||f.sourceByteSize===e.byteSize)&&f.kind===e.kind&&f.sourceVersion===e.sourceVersion&&f.path===`approach-network/${e.sha256}.json`)))
      ctx.addIssue({code:'custom',message:'Network files must match their complete bounded geographic shard bindings'});
  }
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
  schemaVersion: z.union([z.literal(5),z.literal(6),z.literal(7),z.literal(8),z.literal(9),z.literal(10),z.literal(11),z.literal(12),z.literal(13)]), contract: z.enum(["topomare.rockdev.map-pack.v5","topomare.rockdev.map-pack.v6","topomare.rockdev.map-pack.v7","topomare.rockdev.map-pack.v8","topomare.rockdev.map-pack.v9","topomare.rockdev.map-pack.v10","topomare.rockdev.map-pack.v11","topomare.rockdev.map-pack.v12","topomare.rockdev.map-pack.v13"]),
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
  schemaVersion: z.union([z.literal(5),z.literal(6),z.literal(7),z.literal(8),z.literal(9),z.literal(10),z.literal(11),z.literal(12),z.literal(13)]), packId: UuidSchema, requestId: UuidSchema,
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

export function assertPackImageryProvenance(raw:unknown,plan:NationalMapPackPlan){
  const proof=PackImageryProvenanceSchema.parse(raw),mosaic=plan.files.find(f=>f.kind==='ORTHOPHOTO_MOSAIC');
  if(plan.schemaVersion<11||!mosaic||proof.sourceBindingSha256!==mosaic.sourceSha256||proof.policy!==plan.imagery?.policy||
    proof.localPublicationRevision!==plan.imagery.localPublicationRevision)throw Error('Imagery provenance differs from the frozen plan');
  const keys=new Set(nationalPackTiles(plan.request.bounds,mosaic.minimumZoom!,mosaic.maximumZoom!).map(t=>t.join('/')));
  const bounds:[number,number,number,number]=[plan.request.bounds.west,plan.request.bounds.south,plan.request.bounds.east,plan.request.bounds.north];
  const approved=new Set([...plan.catalog.coverage.filter(source=>source.product==='ORTHOPHOTO'&&source.state==='READY'&&
    source.rights.offlineAllowed&&source.rights.redistributionAllowed&&polygonBounds(source.coverage).some(b=>boundsIntersect(b,bounds)))
    .map(source=>JSON.stringify(['CATALOG',source.sourceId,source.sourceVersion])),
    ...plan.imagery.publications.map(p=>JSON.stringify(['PUBLISHED_LOCAL',p.source.sourceId,p.source.sourceVersion]))]);
  if(proof.tiles.length!==keys.size||proof.tiles.some(tile=>!keys.has(tile.coordinate.join('/'))||
    tile.sources.some(s=>!approved.has(JSON.stringify([s.origin,s.sourceId,s.sourceVersion])))))
    throw Error('Imagery provenance contains missing tiles or unbound source identities');
  return proof;
}

export function createNationalMapPackPlan(catalog: RockdevNationalMapCatalog, input: NationalMapPackRequest, packId: string, createdAt: string, coverageDigest: (coverage: unknown) => string, geographicSearch: GeographicSearchSnapshot,mapLayers:MapLayerCatalog,scanCoverage:DiscoveryScanCoverage,geology?:OfflineGeologyBinding,approachNetworks?:NationalPackApproachNetwork[],imagery?:FrozenPackImagery): NationalMapPackPlan {
  const request = NationalMapPackRequestSchema.parse(input);
  if (request.catalogVersion !== catalog.catalogVersion) throw new Error("Refresh the map before requesting this download");
  const b = request.bounds, bounds:[number,number,number,number] = [b.west,b.south,b.east,b.north];
  if (!polygonBounds(catalog.territory).some(p => boundsIntersect(p,bounds))) throw new Error("The selection is outside the configured map coverage");
  const files: NationalMapPackPlan["files"] = [];
  const annotations = catalog.sources.find(source => source.kind === "VECTOR_PMTILES" && source.role === "VECTOR_BASEMAP" && source.vectorSchema === "PROTOMAPS");
  if (!annotations) throw new Error("Place names and POIs are unavailable for this map download");
  const sourceIds = [...new Set([...request.sourceIds, annotations.sourceId,...(request.schemaVersion>=12?catalog.sources.filter(source=>('outdoorContract' in source||request.schemaVersion>=13&&source.role==='AUTHORITY_ROUTES'&&source.rights.offlineAllowed&&source.rights.redistributionAllowed)&&polygonBounds(source.coverage).some(p=>boundsIntersect(p,bounds))).map(source=>source.sourceId):[])])];
  for (const [index,sourceId] of sourceIds.entries()) {
    const source = catalog.sources.find(s => s.sourceId === sourceId);
    if (!source) throw new Error("The selected map source is unavailable");
    const minimumZoom = Math.min(19,source.minimumZoom), maximumZoom = Math.min(request.maximumZoom,source.maximumZoom);
    if (minimumZoom>maximumZoom) throw new Error(`${source.title} is unavailable at the selected zoom`);
    const common = { sourceId, sourceVersion: source.sourceVersion, path: `maps/${index}.pmtiles`,
      minimumZoom, maximumZoom, plannedTiles: nationalPackTiles(b,minimumZoom,maximumZoom).length };
    if (source.kind === "XYZ_RASTER" && "mosaic" in source && source.mosaic) {
      // v11 resolves the best imagery among redistributable sources. An
      // online-only fallback must neither enter a pack nor prohibit an otherwise
      // licensed pack. Legacy plans retain their original admission/digest.
      const coverage = catalog.coverage.filter(s=>s.product==="ORTHOPHOTO" && polygonBounds(s.coverage).some(p=>boundsIntersect(p,bounds))&&
        (request.schemaVersion<11||s.state==='READY'&&s.rights.offlineAllowed&&s.rights.redistributionAllowed));
      if (!coverage.length&&!imagery?.publications.length) throw new Error("No verified orthophoto coverage is available for this selection");
      if (coverage.some(s => s.state!=="READY" || !s.rights.offlineAllowed || !s.rights.redistributionAllowed)) {
        throw new Error("Ortofotos cannot be downloaded for this selection: source access or offline rights are unverified");
      }
      const sourceSha256=coverageDigest(request.schemaVersion>=11?{coverage,imagery}:coverage);
      files.push({ ...common, kind: "ORTHOPHOTO_MOSAIC", sourceSha256, sourceByteSize: null });
      if(request.schemaVersion>=11)files.push({sourceId:'resolved-imagery-provenance',sourceVersion:source.sourceVersion,kind:'IMAGERY_PROVENANCE',
        path:'imagery/provenance.json',sourceSha256,sourceByteSize:null,minimumZoom:null,maximumZoom:null,plannedTiles:0});
    } else {
      if (!("archiveUrl" in source) || !source.rights.offlineAllowed || !source.rights.redistributionAllowed)
        throw new Error(`${source.title} does not permit offline map downloads`);
      if (!polygonBounds(source.coverage).some(p => boundsIntersect(p,bounds))) throw new Error(`${source.title} does not cover this selection`);
      files.push({ ...common, kind: "PMTILES", sourceSha256: source.archiveSha256, sourceByteSize: source.archiveByteSize });
      if(source.role==='AUTHORITY_ROUTES'){
        if(request.schemaVersion<13)throw Error('Authority routes require map-pack v13');
        const evidence=source.authorityRouteSnapshot.evidence;
        files.push({sourceId:sourceId+':evidence',sourceVersion:source.sourceVersion,kind:'AUTHORITY_ROUTE_EVIDENCE',path:`authority-routes/${evidence.sha256}.zip`,
          sourceSha256:evidence.sha256,sourceByteSize:evidence.byteSize,minimumZoom:null,maximumZoom:null,plannedTiles:0});
      }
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
  if(request.schemaVersion>=9&&(request.schemaVersion<11||(request.savedSectorIds?.length??0)>0||approachNetworks!==undefined)){
    if(!approachNetworks)throw Error('This map download needs its frozen pedestrian authoring network');
    for(const raw of approachNetworks){const network=NationalPackApproachNetworkSchema.parse(raw);
      if(coverageDigest(network.manifest)!==network.binding.manifestSha256)throw Error('Authoring network manifest differs from its pinned digest');
      const descriptors=[{sha256:network.binding.manifestSha256,byteSize:new TextEncoder().encode(JSON.stringify(network.manifest)).length,
        kind:'APPROACH_NETWORK_MANIFEST' as const},...network.shardIds.map(id=>({
          ...network.manifest.shards.find(s=>s.shardId===id)!,kind:'APPROACH_NETWORK_SHARD' as const}))];
      // JSON object key order does not affect byte size; the worker writes canonical JSON.
      for(const artifact of descriptors)files.push({sourceId:`${artifact.kind==='APPROACH_NETWORK_MANIFEST'?'approach-manifest':'approach-shard'}:${artifact.sha256}`,
        sourceVersion:network.binding.releaseId,kind:artifact.kind,path:`approach-network/${artifact.sha256}.json`,
        sourceSha256:artifact.sha256,sourceByteSize:artifact.byteSize,minimumZoom:null,maximumZoom:null,plannedTiles:0});
    }
  }
  const navigationDataset=request.navigationDatasetId&&(catalog.schemaVersion===5||catalog.schemaVersion===6)?catalog.navigationDatasets.find(dataset=>dataset.datasetId===request.navigationDatasetId):undefined;
  if(request.navigationDatasetId&&!navigationDataset)throw Error('The selected navigation area is unavailable');
  if(navigationDataset)files.push({sourceId:'navigation:'+navigationDataset.datasetId,sourceVersion:navigationDataset.datasetId,
    kind:'NAVIGATION_BUNDLE',path:'navigation/data.nav',sourceSha256:navigationDataset.bundle.sha256,sourceByteSize:navigationDataset.bundle.byteSize,
    minimumZoom:null,maximumZoom:null,plannedTiles:0});
  return NationalMapPackPlanSchema.parse({ schemaVersion: request.schemaVersion, contract: `topomare.rockdev.map-pack-plan.v${request.schemaVersion}`,
    ...(request.schemaVersion>=9?{approachNetworks,savedSectorContext:{workspaceContract:request.schemaVersion===9?
      'topomare.rockdev.offline.v13':'topomare.rockdev.offline.v14',sectorIds:request.savedSectorIds}}:{}),
    ...(navigationDataset?{navigationDataset}:{}),packId, request, catalog, geographicSearch,mapLayers,scanCoverage,...(geology?{geology}:{}),...(imagery?{imagery}:{}), createdAt, files });
}

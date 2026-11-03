import {PublishedRasterReader} from '@topomare/rockdev-map-delivery';
import {createReadStream} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {z} from 'zod';
import {DiscoveryArtifactSchema,geologyContains,LnegBoundsSchema,LnegContextRequestSchema,LnegContextResponseSchema,
  LnegLegendsRequestSchema,LnegLegendsResponseSchema,LnegLocalMapSchema,LnegMapSummarySchema,LnegRasterReleaseSchema,
  LnegScaleSchema,
  MapLayerDescriptorSchema,type LnegLocalMap,type LnegMapSummary} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {DiscoveryArtifactStore} from './discovery-artifact-store.js';
import {discoveryDigest,discoveryFail,discoveryTransaction} from './discovery-support.js';
import {lnegCoverage,lnegCollectionId,type LnegScale} from './lneg-ogc-coverage.js';
import {PublishedGeologyService} from './published-geology-service.js';

interface MapRow {id:string;scale_denominator:LnegScale;metadata:Omit<LnegLocalMap,'footprint'|'originals'|'printedLegends'|'tiles'>;
  footprint:LnegLocalMap['footprint'];originals:LnegLocalMap['originals'];printed_legends:LnegLocalMap['printedLegends'];tiles:LnegLocalMap['tiles'];revision:string}
const LNEG_LAYER_ID='lneg-geological-sheets';
/** Validate the audit's exact matching feature through the live item endpoint.
 * A dense bbox may take many pages even when the audited feature is on page one. */
export async function importAuditedFeature(scale:LnegScale,id:string,
  delay:(ms:number)=>Promise<unknown>=(ms)=>new Promise(resolve=>setTimeout(resolve,ms))){
  for(let attempt=0;attempt<3;attempt++){
    try{return await lnegCoverage.outline(lnegCollectionId(scale),id);}
    catch(error){
      const message=error instanceof Error?error.message:'';
      const transient=error instanceof Error&&
        (error.name==='TimeoutError'||error.name==='TypeError'||/^LNEG OGC API returned (?:429|5\d\d)$/u.test(message));
      if(!transient||attempt===2)throw error;
      await delay(500*2**attempt);
    }
  }
  throw Error('Unreachable LNEG OGC import retry state');
}
const summary=(row:MapRow):LnegMapSummary=>LnegMapSummarySchema.parse({id:row.id,scale:row.scale_denominator,
  title:row.metadata.title,sourcePage:row.metadata.sourcePage,revision:row.revision,legendCount:row.printed_legends.length});
const asMap=(row:MapRow):LnegLocalMap=>LnegLocalMapSchema.parse({...row.metadata,id:row.id,scale:row.scale_denominator,
  footprint:row.footprint,originals:row.originals,printedLegends:row.printed_legends,tiles:row.tiles});

/** Imported maps remain immutable. Activation changes the display release, never scan evidence. */
export async function importLnegRasterRelease(pool:DatabasePool,raw:unknown,store=new DiscoveryArtifactStore(),
  onMapValidated?:(id:string)=>void){
  const packet=LnegRasterReleaseSchema.parse(raw),{id,manifestSha256,...content}=packet;
  if(discoveryDigest(content)!==manifestSha256)discoveryFail('lneg_release_digest','LNEG raster manifest changed');
  await store.verify(packet.coverageAudit);
  if(packet.coverageAudit.byteSize>16*1024**2)discoveryFail('lneg_coverage_audit_budget','LNEG coverage audit exceeds 16 MiB');
  const audit=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.lneg-coverage-audit.v1'),
  observedAt:z.string().datetime({offset:true}),maps:z.array(z.object({id:z.string(),scale:LnegScaleSchema,
      matched:z.boolean(),featureCount:z.number().int().nonnegative(),
      featureIdsSha256:z.string().regex(/^[a-f0-9]{64}$/u),
      sampleFeatureIds:z.array(z.string().min(1).max(200)).max(10)}).passthrough()).max(500),
    deferred:z.array(z.object({id:z.string(),matched:z.boolean()}).passthrough()).max(500)}).passthrough()
    .parse(JSON.parse(await readFile(await store.path(packet.coverageAudit),'utf8')));
  if(audit.observedAt!==packet.coverageObservedAt||audit.deferred.some(item=>item.matched)||
    audit.maps.some(item=>item.matched!==(item.featureCount>0)))
    discoveryFail('lneg_coverage_audit','LNEG coverage audit is incomplete or has required deferred maps');
  const audited=new Map(audit.maps.map(item=>[item.id,item]));
  const published=new Set(packet.maps.map(map=>map.id));
  if(audited.size!==audit.maps.length||published.size!==packet.maps.length||
    audit.maps.some(item=>item.matched!==published.has(item.id))||
    packet.maps.some(map=>audited.get(map.id)?.scale!==map.scale))
    discoveryFail('lneg_coverage_audit','Published maps differ from matching OGC coverage evidence');
  if(new Set(packet.maps.map(map=>map.scale)).size!==3)
    discoveryFail('lneg_release_scales','A raster release requires all three LNEG scales');
  const reader=new PublishedRasterReader(a=>store.path(a));
  for(const map of packet.maps){
    for(const original of map.originals)await store.verify(original.artifact);
    await store.verify(map.georeference.report);
    for(const legend of map.printedLegends)await store.verify(legend);
    await store.verify(map.tiles.artifact);
    await reader.verifyRasterArchive(map.tiles.artifact,map.tiles.minimumZoom,map.tiles.maximumZoom);
    const entry=audited.get(map.id)!;
    const featureId=entry.sampleFeatureIds[0];
    if(entry.featureCount!==1||entry.sampleFeatureIds.length!==1||!featureId||
      createHash('sha256').update(featureId).digest('hex')!==entry.featureIdsSha256)
      discoveryFail('lneg_coverage_audit','LNEG matching feature evidence changed');
    const feature=await importAuditedFeature(map.scale,featureId);
    const result=await pool.query(`SELECT ST_Area(ST_Intersection(ST_MakeValid(ST_GeomFromGeoJSON($1)),
      ST_MakeValid(ST_GeomFromGeoJSON($2))))>0 matched`,
      [JSON.stringify(map.footprint),JSON.stringify(feature.geometry)]);
    if(!result.rows[0]?.matched)
      discoveryFail('lneg_unmatched_map',`Map ${map.id} has no matching live OGC lithology coverage`);
    onMapValidated?.(map.id);
  }
  return discoveryTransaction(pool,async db=>{
    const existing=(await db.query<{revision:string;manifest_sha256:string}>(`SELECT revision::text,manifest_sha256
      FROM rockdev.lneg_raster_releases WHERE id=$1`,[id])).rows[0];
    if(existing){if(existing.manifest_sha256!==manifestSha256)discoveryFail('lneg_release_conflict','Raster release ID changed');
      return {id,revision:existing.revision,replayed:true};}
    const release=(await db.query<{revision:string}>(`INSERT INTO rockdev.lneg_raster_releases(id,manifest_sha256,manifest)
      VALUES($1,$2,$3) RETURNING revision::text`,[id,manifestSha256,JSON.stringify(content)])).rows[0]!;
    for(const map of packet.maps)await db.query(`INSERT INTO rockdev.lneg_raster_maps
      (release_id,id,scale_denominator,metadata,originals,printed_legends,tiles,footprint,alignment_error_metres)
      VALUES($1,$2,$3,$4,$5,$6,$7,ST_Multi(ST_GeomFromGeoJSON($8)),$9)`,[id,map.id,map.scale,
        JSON.stringify({title:map.title,sourcePage:map.sourcePage,rights:map.rights,georeference:map.georeference,
          alignmentErrorMetres:map.alignmentErrorMetres}),
        JSON.stringify(map.originals),JSON.stringify(map.printedLegends),JSON.stringify(map.tiles),JSON.stringify(map.footprint),
        map.alignmentErrorMetres]);
    return {id,revision:release.revision,replayed:false};
  });
}
export async function activateLnegRasterRelease(pool:DatabasePool,id:string){
  return discoveryTransaction(pool,async db=>{
    const release=(await db.query<{revision:string}>(`SELECT revision::text FROM rockdev.lneg_raster_releases WHERE id=$1`,[id])).rows[0];
    if(!release)discoveryFail('lneg_release_missing','Raster release has not been retained');
    await db.query(`UPDATE rockdev.lneg_raster_control SET release_id=$1,activated_at=clock_timestamp() WHERE singleton`,[id]);
    return {id,revision:release.revision};
  });
}

export class LnegLocationService {
  readonly store=new DiscoveryArtifactStore();
  constructor(private readonly db:Pick<DatabasePool,'query'>,
    private readonly coverage:Pick<PublishedGeologyService,'forPoint'|'outline'>=new PublishedGeologyService(db)){}
  async current(){return (await this.db.query<{id:string;revision:string}>(`SELECT r.id,r.revision::text FROM rockdev.lneg_raster_control c
    JOIN rockdev.lneg_raster_releases r ON r.id=c.release_id`)).rows[0]??null;}
  async layer(){
    const current=(await this.db.query<{revision:string}>(`SELECT r.revision::text FROM rockdev.geology_data_activations a
      JOIN rockdev.geology_data_releases r ON r.id=a.release_id ORDER BY a.sequence DESC LIMIT 1`)).rows[0];
    return MapLayerDescriptorSchema.parse({id:LNEG_LAYER_ID,title:'LNEG · Cartas geológicas',kind:'GEOLOGY',modality:null,
      revision:current?.revision??'0',availability:current?'READY':'UNAVAILABLE',minimumZoom:8,maximumZoom:15,
      tiles:`/api/v1/rockdev/geology/rock-types/tiles/{z}/{x}/{y}?revision=${current?.revision??'0'}&format=vector&display=2`,vectorSourceLayer:'units',legend:[],sources:[],cells:[],
      sourcesTruncated:false,footprint:null,offlineAllowed:true,delivery:'IMMUTABLE',
      provider:{title:'LNEG — Carta Geológica de Portugal',attribution:'LNEG — Laboratório Nacional de Energia e Geologia, I.P.',
        url:'https://ogcapi.lneg.pt/collections?f=html',note:'Polygons come from the same retained LNEG vector dataset as coordinate inspection. Zoom in for finer source mapping. Colours distinguish geological units; inspect a location for lithology and age.'}});
  }
  private async mapRows(revision:string,bounds?:z.infer<typeof LnegBoundsSchema>){
    const args:unknown[]=[revision];let clause='';
    if(bounds){args.push(bounds.west,bounds.south,bounds.east,bounds.north);
      clause='AND m.footprint && ST_MakeEnvelope($2,$3,$4,$5,4326)';}
    return (await this.db.query<MapRow>(`SELECT m.id,m.scale_denominator,m.metadata,m.originals,m.printed_legends,m.tiles,
      ST_AsGeoJSON(m.footprint,8)::jsonb footprint,r.revision::text revision
      FROM rockdev.lneg_raster_maps m JOIN rockdev.lneg_raster_releases r ON r.id=m.release_id
      WHERE r.revision=$1 ${clause} ORDER BY m.scale_denominator,m.id LIMIT 501`,args)).rows;
  }
  async context(raw:unknown,revision?:string){
    const input=LnegContextRequestSchema.parse(raw),current=await this.current();
    const samples=[];let observedAt=new Date().toISOString();
    for(const coordinate of input.coordinates){
      const resolved=await this.coverage.forPoint(coordinate,revision);observedAt=resolved.observedAt;
      const delta=0.00001,rows=current&&resolved.scale?await this.mapRows(current.revision,
        {west:coordinate[0]-delta,south:coordinate[1]-delta,east:coordinate[0]+delta,north:coordinate[1]+delta}):[];
      const maps=rows.filter(row=>row.scale_denominator===resolved.scale&&geologyContains(coordinate,row.footprint)).map(summary);
      samples.push({coordinate,status:resolved.scale?'MAPPED' as const:'MISSING' as const,selectedScale:resolved.scale,
        units:resolved.features.map(f=>f.unit),maps});
    }
    return LnegContextResponseSchema.parse({schemaVersion:5,contract:'topomare.rockdev.geology-context.v5',
      observedAt,source:'LNEG OGC API',samples});
  }
  async map(id:string,revision:string){
    const row=(await this.db.query<MapRow>(`SELECT m.id,m.scale_denominator,m.metadata,m.originals,m.printed_legends,m.tiles,
      ST_AsGeoJSON(m.footprint,8)::jsonb footprint,r.revision::text revision FROM rockdev.lneg_raster_maps m
      JOIN rockdev.lneg_raster_releases r ON r.id=m.release_id WHERE m.id=$1 AND r.revision=$2`,[id,revision])).rows[0];
    if(!row)discoveryFail('lneg_map_missing','Retained map is unavailable');
    return {schemaVersion:5,contract:'topomare.rockdev.local-map.v5',revision,map:asMap(row)};
  }
  async artifact(id:string,revision:string,digest:string){
    const {map}=await this.map(id,revision),found=[...map.originals.map(o=>o.artifact),...map.printedLegends,map.georeference.report]
      .find(a=>a.sha256===digest);
    if(!found)discoveryFail('lneg_artifact_missing','Artifact is not part of this printed map');
    const artifact=DiscoveryArtifactSchema.parse(found);return {artifact,stream:createReadStream(await this.store.path(artifact))};
  }
  async legends(raw:unknown){
    const input=LnegLegendsRequestSchema.parse(raw),current=await this.current(),{page,zoom,...bounds}=input;
    if(!current)return LnegLegendsResponseSchema.parse({schemaVersion:5,contract:'topomare.rockdev.geology-legends.v5',
      observedAt:new Date().toISOString(),page,pageSize:20,total:0,maps:[]});
    const rows=await this.mapRows(current.revision,bounds);
    if(rows.length>500)discoveryFail('lneg_map_budget','Too many retained maps in this view');
    const observedAt=new Date().toISOString(),matches=rows.map(summary);
    return LnegLegendsResponseSchema.parse({schemaVersion:5,contract:'topomare.rockdev.geology-legends.v5',
      observedAt,page,pageSize:20,total:matches.length,maps:matches.slice((page-1)*20,page*20)});
  }
  async outline(collectionId:string,featureId:string,revision?:string){
    return this.coverage.outline(collectionId,featureId,revision);
  }
}

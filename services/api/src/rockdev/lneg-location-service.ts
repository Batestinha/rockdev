import {createReadStream} from 'node:fs';
import {readFile} from 'node:fs/promises';
import sharp from 'sharp';
import {z} from 'zod';
import {PublishedRasterReader,publishedTileBounds,compositeLnegPixels} from '@topomare/rockdev-map-delivery';
import {DiscoveryArtifactSchema,geologyContains,LnegBoundsSchema,LnegContextRequestSchema,LnegContextResponseSchema,
  LnegLegendsRequestSchema,LnegLegendsResponseSchema,LnegLocalMapSchema,LnegMapSummarySchema,LnegRasterReleaseSchema,
  LnegScaleSchema,
  MapLayerDescriptorSchema,type LnegLocalMap,type LnegMapSummary} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {DiscoveryArtifactStore} from './discovery-artifact-store.js';
import {discoveryDigest,discoveryFail,discoveryTransaction} from './discovery-support.js';
import {lnegCoverage,type LnegScale} from './lneg-ogc-coverage.js';

interface MapRow {id:string;scale_denominator:LnegScale;metadata:Omit<LnegLocalMap,'footprint'|'originals'|'printedLegends'|'tiles'>;
  footprint:LnegLocalMap['footprint'];originals:LnegLocalMap['originals'];printed_legends:LnegLocalMap['printedLegends'];tiles:LnegLocalMap['tiles'];revision:string}
const LNEG_LAYER_ID='lneg-geological-sheets';
const noReleaseTile=sharp({create:{width:256,height:256,channels:4,
  background:{r:0,g:0,b:0,alpha:0}}}).png().toBuffer();
const boundsOf=(geometry:LnegLocalMap['footprint'])=>{
  let west=Infinity,south=Infinity,east=-Infinity,north=-Infinity;
  for(const polygon of geometry.type==='Polygon'?[geometry.coordinates]:geometry.coordinates)
    for(const ring of polygon)for(const [x,y] of ring){west=Math.min(west,x);south=Math.min(south,y);east=Math.max(east,x);north=Math.max(north,y);}
  return {west,south,east,north};
};
/** LNEG's bbox endpoint can return an empty page for a tight sheet envelope.
 * Query the same stable grid used by the retained coverage audit, then test
 * actual polygon overlap in PostGIS. */
export function lnegAuditWindows(geometry:LnegLocalMap['footprint'],scale:LnegScale){
  const bounds=boundsOf(geometry),width=scale===50000?0.25:scale===200000?1:2;
  const windows:{west:number;south:number;east:number;north:number}[]=[];
  for(let south=Math.floor(bounds.south/width)*width;south<bounds.north;south+=width)
    for(let west=Math.floor(bounds.west/width)*width;west<bounds.east;west+=width)
      windows.push({west,south,east:west+width,north:south+width});
  if(windows.length>128)discoveryFail('lneg_coverage_window_budget','LNEG map spans too many audit windows');
  return windows;
}
export async function importCoverageWindow(window:ReturnType<typeof lnegAuditWindows>[number],scale:LnegScale,
  delay:(ms:number)=>Promise<unknown>=(ms)=>new Promise(resolve=>setTimeout(resolve,ms))){
  for(let attempt=0;attempt<3;attempt++){
    try{return await lnegCoverage.forBounds(window,scale);}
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
      matched:z.boolean(),featureCount:z.number().int().nonnegative()}).passthrough()).max(500),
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
    // Every published footprint must have polygon area in the matching OGC collection.
    let matched=false;
    for(const window of lnegAuditWindows(map.footprint,map.scale)){
      if(matched)break;
      const features=(await importCoverageWindow(window,map.scale)).features;
      if(!features.length)continue;
      const result=await pool.query(`SELECT EXISTS(SELECT 1 FROM jsonb_array_elements($2::jsonb) f
        WHERE ST_Area(ST_Intersection(ST_MakeValid(ST_GeomFromGeoJSON($1)),
          ST_MakeValid(ST_GeomFromGeoJSON(f::text))))>0) matched`,
        [JSON.stringify(map.footprint),JSON.stringify(features.map(f=>f.geometry))]);
      matched=Boolean(result.rows[0]?.matched);
    }
    if(!matched)discoveryFail('lneg_unmatched_map',`Map ${map.id} has no matching OGC lithology coverage`);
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
  private readonly reader=new PublishedRasterReader(a=>this.store.path(a));
  private readonly tileCache=new Map<string,{until:number;value:Promise<Buffer>}>();
  constructor(private readonly db:Pick<DatabasePool,'query'>){}
  async current(){return (await this.db.query<{id:string;revision:string}>(`SELECT r.id,r.revision::text FROM rockdev.lneg_raster_control c
    JOIN rockdev.lneg_raster_releases r ON r.id=c.release_id`)).rows[0]??null;}
  async layer(){
    const current=await this.current();
    return MapLayerDescriptorSchema.parse({id:LNEG_LAYER_ID,title:'LNEG · Cartas geológicas',kind:'GEOLOGY',modality:null,
      revision:current?.revision??'0',availability:current?'READY':'UNAVAILABLE',minimumZoom:8,maximumZoom:15,
      tiles:`/api/v5/rockdev/geology/tiles/${current?.revision??'0'}/{z}/{x}/{y}.png`,legend:[],sources:[],cells:[],
      sourcesTruncated:false,footprint:null,offlineAllowed:true,delivery:'LIVE',
      provider:{title:'LNEG — Carta Geológica de Portugal',attribution:'LNEG — Laboratório Nacional de Energia e Geologia, I.P.',
        url:'https://ogcapi.lneg.pt/collections?f=html',note:'Raster scale follows the finest LNEG OGC lithology at each location. Printed legends belong to the matching retained map.'}});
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
  async context(raw:unknown){
    const input=LnegContextRequestSchema.parse(raw),current=await this.current();
    const samples=[];let observedAt=new Date().toISOString();
    for(const coordinate of input.coordinates){
      const resolved=await lnegCoverage.forPoint(coordinate);observedAt=resolved.observedAt;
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
  private async coverage(bounds:z.infer<typeof LnegBoundsSchema>){
    const scales=[50000,200000,1000000] as const;
    const values=await Promise.all(scales.map(scale=>lnegCoverage.forBounds(bounds,scale)));
    return {observedAt:values[0]!.observedAt,byScale:new Map(scales.map((scale,i)=>[scale,values[i]!.features]))};
  }
  async legends(raw:unknown){
    const input=LnegLegendsRequestSchema.parse(raw),current=await this.current(),{page,zoom,...bounds}=input;
    if(!current)return LnegLegendsResponseSchema.parse({schemaVersion:5,contract:'topomare.rockdev.geology-legends.v5',
      observedAt:new Date().toISOString(),page,pageSize:20,total:0,maps:[]});
    const rows=await this.mapRows(current.revision,bounds);
    if(rows.length>500)discoveryFail('lneg_map_budget','Too many retained maps in this view');
    let ids:Set<string>,observedAt:string;
    if(zoom!==undefined){({ids,observedAt}=await this.usedMapIds(current.revision,bounds,zoom));}
    else{
    const coverage=await this.coverage(bounds);observedAt=coverage.observedAt;
    const geometries=[50000,200000,1000000].map(scale=>coverage.byScale.get(scale as LnegScale)!.map(f=>f.geometry));
    const result=await this.db.query<{id:string}>(`WITH source AS (
      SELECT scale,ST_UnaryUnion(ST_Collect(ST_Multi(ST_GeomFromGeoJSON(value::text)))) geom
      FROM (SELECT 50000 scale,value FROM jsonb_array_elements($1::jsonb)
        UNION ALL SELECT 200000,value FROM jsonb_array_elements($2::jsonb)
        UNION ALL SELECT 1000000,value FROM jsonb_array_elements($3::jsonb)) features GROUP BY scale
    ), selected AS (
      SELECT scale,CASE WHEN scale=50000 THEN geom ELSE ST_Difference(geom,
        coalesce((SELECT ST_UnaryUnion(ST_Collect(f.geom)) FROM source f WHERE f.scale<source.scale),
          ST_GeomFromText('POLYGON EMPTY',4326))) END geom FROM source
    ) SELECT m.id FROM rockdev.lneg_raster_maps m JOIN rockdev.lneg_raster_releases r ON r.id=m.release_id
      JOIN selected s ON s.scale=m.scale_denominator
      WHERE r.revision=$4 AND m.footprint && ST_MakeEnvelope($5,$6,$7,$8,4326)
        AND ST_Area(ST_Intersection(m.footprint,ST_Intersection(s.geom,ST_MakeEnvelope($5,$6,$7,$8,4326))))>0
      ORDER BY m.scale_denominator,m.id`,[...geometries.map(value=>JSON.stringify(value)),current.revision,
        bounds.west,bounds.south,bounds.east,bounds.north]);
    ids=new Set(result.rows.map(r=>r.id));}
    const matches=rows.filter(row=>ids.has(row.id)).map(summary);
    return LnegLegendsResponseSchema.parse({schemaVersion:5,contract:'topomare.rockdev.geology-legends.v5',
      observedAt,page,pageSize:20,total:matches.length,maps:matches.slice((page-1)*20,page*20)});
  }
  async outline(collectionId:string,featureId:string){
    return lnegCoverage.outline(collectionId,featureId);
  }
  async tile(revision:string,z:number,x:number,y:number){
    if(!Number.isInteger(z)||z<8||z>15||!Number.isInteger(x)||!Number.isInteger(y)||x<0||y<0||x>=2**z||y>=2**z)
      discoveryFail('lneg_tile_coordinates','Geological tiles require zoom 8–15 and valid coordinates');
    if(revision==='0')return noReleaseTile;
    const key=`${revision}/${z}/${x}/${y}`,prior=this.tileCache.get(key);
    if(prior&&prior.until>Date.now())return prior.value;
    const value=this.render(revision,z,x,y);this.tileCache.set(key,{until:Date.now()+300000,value});
    value.catch(()=>{if(this.tileCache.get(key)?.value===value)this.tileCache.delete(key);});
    while(this.tileCache.size>128)this.tileCache.delete(this.tileCache.keys().next().value!);
    return value;
  }
  private async render(revision:string,z:number,x:number,y:number){
    const {pixels}=await this.composite(revision,z,x,y);
    return sharp(pixels,{raw:{width:256,height:256,channels:4}}).png().toBuffer();
  }
  private async usedMapIds(revision:string,bounds:z.infer<typeof LnegBoundsSchema>,zoom:number){
    const n=2**zoom,toX=(lon:number)=>Math.max(0,Math.min(n-1,Math.floor((lon+180)/360*n)));
    const toY=(lat:number)=>Math.max(0,Math.min(n-1,Math.floor((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n)));
    const west=toX(bounds.west),east=toX(bounds.east),north=toY(bounds.north),south=toY(bounds.south);
    if((east-west+1)*(south-north+1)>64)discoveryFail('lneg_view_budget','Zoom in to list all displayed geological maps');
    const ids=new Set<string>();let observedAt=new Date().toISOString();
    for(let y=north;y<=south;y++)for(let x=west;x<=east;x++){
      const result=await this.composite(revision,zoom,x,y,bounds);
      observedAt=result.observedAt;
      for(const id of result.usedMapIds)ids.add(id);
    }
    return {ids,observedAt};
  }
  private async composite(revision:string,z:number,x:number,y:number,usageBounds?:z.infer<typeof LnegBoundsSchema>){
    const [west,south,east,north]=publishedTileBounds(z,x,y),bounds={west,south,east,north};
    const coverage=await this.coverage(bounds),rows=await this.mapRows(revision,bounds);
    const maps=await Promise.all(rows.map(async row=>({id:row.id,scale:row.scale_denominator,footprint:row.footprint,
      pixels:await this.reader.artifactPixels(row.tiles.artifact,z,x,y)??null})));
    const features=[...coverage.byScale.values()].flat();
    return {...compositeLnegPixels(z,x,y,features,maps,usageBounds),observedAt:coverage.observedAt};
  }
}

import {z} from 'zod';
import {LAND_OVERLAYS,LAND_SOURCES,LandVectorReleaseSchema,OverlayLayerSchema,type LandVectorRelease,type OverlayLayer} from '@topomare/rockdev-contracts';
import {LandContextService,LandOverlayDetailError,OWNERSHIP_SOURCE_VALUES} from './land-context-service.js';
import {discoveryUuid,discoveryFail,type DiscoveryDatabase} from './discovery-support.js';

type Kind=keyof typeof LAND_OVERLAYS;
type Source={release:LandVectorRelease;stale:boolean};
type Refloa={id:string;key:string;acquired_at:Date;feature_count:number;next_refresh_at:Date|null};
export async function landOverlayModel(db:DiscoveryDatabase){
  const rows=(await db.query(`SELECT s.key,s.state,s.next_refresh_at,r.manifest FROM rockdev.land_data_sources s
    JOIN rockdev.land_data_releases r ON r.id=s.active_release_id WHERE s.enabled AND s.key IN ('cos2025','ifap-baldios2025') ORDER BY s.key`)).rows;
  const local=new Map<string,Source>(rows.map(r=>[r.key,{release:LandVectorReleaseSchema.parse(r.manifest),stale:r.state!=='READY'||r.next_refresh_at<=new Date()}]));
  const refloa=(await db.query<Refloa>(`SELECT s.id,p.key,s.acquired_at,s.feature_count,p.next_refresh_at
    FROM rockdev.scanning_source_packages p JOIN rockdev.overlay_sources o ON o.source_id=p.id
    JOIN rockdev.scanning_source_snapshots s ON s.id=p.active_snapshot_id
    WHERE p.key=ANY($1) AND p.enabled AND o.publication_allowed AND s.state='COMPLETE' ORDER BY p.key`,
    [['icnf.refloa-rf','icnf.refloa-aicnf']])).rows;
  return {local,refloa};
}
type Model=Awaited<ReturnType<typeof landOverlayModel>>;
function descriptor(kind:Kind,model:Model):OverlayLayer|undefined{
  const definition=LAND_OVERLAYS[kind],source=model.local.get(kind==='classification'?'cos2025':'ifap-baldios2025');
  const refloa=kind==='ownership'?model.refloa:[];
  if(!source&&!refloa.length)return undefined;
  const sourceIds=[...(source?[source.release.id]:[]),...refloa.map(s=>s.id)];
  const snapshotId=discoveryUuid('land-overlay:1:'+kind+':'+sourceIds.join(':'));
  const stale=source?.stale||refloa.some(s=>s.next_refresh_at&&s.next_refresh_at<=new Date())||kind==='ownership'&&(!source||refloa.length<2);
  return OverlayLayerSchema.parse({id:definition.id,key:definition.key,title:definition.title,group:kind==='classification'?'PLANNING':'FORESTRY',
    color:kind==='classification'?'#99b86b':'#3fa787',snapshotId,status:stale?'STALE':'READY',failure:null,selectable:false,
    sourceUrl:kind==='classification'?LAND_SOURCES[0].url:'https://geocatalogo.icnf.pt/geovisualizador/refloa/',
    metadataUrl:kind==='classification'?LAND_SOURCES[0].metadataUrl:LAND_SOURCES[1].metadataUrl,
    attribution:kind==='classification'?'DGT · COS2025v1 · Série 2':'ICNF · REFLOA; IFAP · iSIP Baldios 2025',
    license:'Source attribution and source-specific reuse terms apply.',sourceDate:null,
    acquiredAt:source?.release.acquiredAt??refloa[0]!.acquired_at.toISOString(),
    featureCount:(source?.release.featureCount??0)+refloa.reduce((n,s)=>n+Number(s.feature_count),0),
    tiles:`/v1/rockdev/overlays/${definition.id}/${snapshotId}/tiles/{z}/{x}/{y}.mvt`});
}
export async function landOverlayCatalog(db:DiscoveryDatabase){
  const model=await landOverlayModel(db);return (['classification','ownership'] as const).flatMap(kind=>{const layer=descriptor(kind,model);return layer?[layer]:[];});
}
export const isLandOverlay=(sourceId:unknown)=>Object.values(LAND_OVERLAYS).some(layer=>layer.id===sourceId);

// Simplify only clipped, bounded input before union. The original retained
// records and their exact coordinate-inspection geometry are never modified.
export const LAND_TILE_SQL=`WITH extent AS MATERIALIZED(SELECT ST_TileEnvelope($1,$2,$3) box,40075016.686/power(2,$1)/4096 pixel),
  refloa AS MATERIALIZED(SELECT p.geometry,coalesce(m.value,'UNKNOWN') category FROM rockdev.overlay_feature_parts p
    JOIN rockdev.scanning_source_features f ON f.snapshot_id=p.snapshot_id AND f.feature_key=p.feature_key
    CROSS JOIN extent LEFT JOIN jsonb_each_text($6::jsonb) m ON m.key=regexp_replace(btrim(rockdev.overlay_search_text(
      coalesce(f.properties->>'PROPRIEDA',f.properties->>'FIRST_PROPRIEDA',''))),'[[:space:]]+',' ','g')
    WHERE p.snapshot_id=ANY($5::uuid[]) AND p.geometry&&box LIMIT 3001),
  input AS(SELECT ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(geometry),4326),3857) geometry,category
      FROM jsonb_to_recordset($4::jsonb) r(geometry jsonb,category text)
    UNION ALL SELECT geometry,category FROM refloa),
  clipped AS MATERIALIZED(SELECT category,ST_ReducePrecision(ST_CollectionExtract(ST_Intersection(geometry,box),3),pixel) g
    FROM input,extent WHERE (SELECT count(*) FROM refloa)<=3000),
  budget AS(SELECT coalesce(sum(ST_NPoints(g)),0)::int vertices FROM clipped),
  grouped AS MATERIALIZED(SELECT category,ST_UnaryUnion(ST_Collect(g)) g FROM clipped
    WHERE (SELECT vertices FROM budget)<=200000 AND NOT ST_IsEmpty(g) GROUP BY category),
  known AS MATERIALIZED(SELECT * FROM grouped WHERE category<>'UNKNOWN'),
  conflicts AS(SELECT ST_UnaryUnion(ST_Collect(ST_Intersection(a.g,b.g))) g FROM known a JOIN known b
    ON $7::boolean AND a.category<b.category AND a.g&&b.g),
  known_area AS(SELECT ST_UnaryUnion(ST_Collect(g)) g FROM known),
  shapes AS(SELECT category,g FROM grouped WHERE NOT $7::boolean
    UNION ALL SELECT category,CASE WHEN category='UNKNOWN' THEN ST_Difference(grouped.g,coalesce(known_area.g,ST_GeomFromText('POLYGON EMPTY',3857)))
      ELSE ST_Difference(grouped.g,coalesce(conflicts.g,ST_GeomFromText('POLYGON EMPTY',3857))) END FROM grouped,conflicts,known_area WHERE $7::boolean
    UNION ALL SELECT 'CONFLICTING',g FROM conflicts WHERE $7::boolean AND g IS NOT NULL),
  tile AS(SELECT category,'fill' kind,ST_AsMVTGeom(ST_CollectionExtract(g,3),box,4096,0,true) geom FROM shapes,extent WHERE NOT ST_IsEmpty(g))
  SELECT (SELECT count(*)::int FROM refloa) parts,(SELECT vertices FROM budget) vertices,
    coalesce((SELECT ST_AsMVT(tile,'objects',4096,'geom') FROM tile WHERE geom IS NOT NULL),'') tile`;

export class LandOverlayService {
  private cache=new Map<string,Buffer>();private cacheBytes=0;
  constructor(private land:LandContextService){}
  async tile(db:DiscoveryDatabase,raw:unknown,signal?:AbortSignal){
    const p=z.object({sourceId:z.string().uuid(),snapshotId:z.string().uuid(),z:z.coerce.number().int().min(0).max(18),
      x:z.coerce.number().int().nonnegative(),y:z.coerce.number().int().nonnegative()}).strict().parse(raw);
    const kind=(Object.keys(LAND_OVERLAYS) as Kind[]).find(k=>LAND_OVERLAYS[k].id===p.sourceId);
    if(!kind||p.x>=2**p.z||p.y>=2**p.z)discoveryFail('overlay_tile_coordinate','Invalid land tile coordinate');
    const model=await landOverlayModel(db),layer=descriptor(kind,model);
    // Revalidate active source/revocation state before serving cached geometry.
    if(!layer||layer.snapshotId!==p.snapshotId)discoveryFail('overlay_object_unavailable','Land overlay release unavailable');
    // Compatibility for pre-v2 clients; normal maps now use immutable all-zoom display releases.
    if(p.z<(kind==='classification'?12:10))throw new LandOverlayDetailError();
    const key=[p.sourceId,p.snapshotId,p.z,p.x,p.y].join(':'),cached=this.cache.get(key);if(cached)return cached;
    const scale=2**p.z,longitude=(x:number)=>x/scale*360-180,latitude=(y:number)=>Math.atan(Math.sinh(Math.PI*(1-2*y/scale)))*180/Math.PI;
    const source=model.local.get(kind==='classification'?'cos2025':'ifap-baldios2025');
    let parts:{geometry:unknown;category:string}[]=[];
    if(source){signal?.throwIfAborted();const snapshot=await this.land.snapshot(source.release);
      try{parts=snapshot.forBounds([longitude(p.x),latitude(p.y+1),longitude(p.x+1),latitude(p.y)]);}finally{snapshot.close();}}
    signal?.throwIfAborted();
    const result=(await db.query<{parts:number;vertices:number;tile:Buffer}>(LAND_TILE_SQL,[p.z,p.x,p.y,JSON.stringify(parts),
      kind==='ownership'?model.refloa.map(s=>s.id):[],JSON.stringify(OWNERSHIP_SOURCE_VALUES),kind==='ownership'])).rows[0]!;
    if(result.parts>3000||result.vertices>200000||result.tile.length>2*1024**2)throw new LandOverlayDetailError();
    while(this.cache.size>=128||this.cacheBytes+result.tile.length>16*1024**2){const first=this.cache.keys().next().value;if(!first)break;
      this.cacheBytes-=this.cache.get(first)!.length;this.cache.delete(first);}
    this.cache.set(key,result.tile);this.cacheBytes+=result.tile.length;return result.tile;
  }
}

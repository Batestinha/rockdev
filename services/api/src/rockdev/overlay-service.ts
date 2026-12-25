import {createHash} from 'node:crypto';
import {z} from 'zod';
import {OverlayCatalogSchema,OverlayFeatureListSchema,OverlayIdentifyRequestSchema,OverlayObjectDetailSchema,
  ScanningDatasetPreviewRequestSchema,OverlayObjectPreviewRequestSchema,OverlayObjectPreviewSchema,OverlayObjectRefSchema,UNESCO_GEOPARK_REVIEW,
  type IcnfOverlayDefinition,type OverlayObjectRef,type OverlayFeature,type OverlayObjectDetail} from '@topomare/rockdev-contracts';
import {discoveryDigest,discoveryFail,type DiscoveryDatabase} from './discovery-support.js';
import {PublishedGeologyService} from './published-geology-service.js';
import {selectionCellCtes} from './scanning-selection-geometry.js';
import {gridSql,scannerGrid,type ScannerGrid} from './regional-grid.js';

const sha=(bytes:Buffer)=>createHash('sha256').update(bytes).digest('hex');
// Only admin scanner routes may include unregistered private source packages.
// Registered sources always retain their publication restrictions.
const allowedSource=(scanning:boolean)=>scanning?'(o.source_id IS NULL OR o.publication_allowed)':'o.publication_allowed';
export type OverlayFeatureRow={source_id:string;snapshot_id:string;feature_key:string;name:string;properties:Record<string,unknown>;
  definition:IcnfOverlayDefinition|null;source_label:string;source_url:string|null;
  acquired_at:Date;bounds:[number,number,number,number];selectable:boolean};
export const overlayFeatureColumns=`s.source_id,f.snapshot_id,f.feature_key,f.name,f.properties,o.definition,s.acquired_at,
  p.label source_label,p.adapter_config->>'url' source_url,
  ARRAY[ST_XMin(f.geometry),ST_YMin(f.geometry),ST_XMax(f.geometry),ST_YMax(f.geometry)] bounds,
  ST_Dimension(f.geometry)=2 AND coalesce((o.definition->>'selectable')::boolean,true) selectable`;
export const overlayFeatureTables=`rockdev.scanning_source_features f JOIN rockdev.scanning_source_snapshots s ON s.id=f.snapshot_id
  JOIN rockdev.scanning_source_packages p ON p.id=s.source_id LEFT JOIN rockdev.overlay_sources o ON o.source_id=s.source_id`;
function sourceUrl(value:unknown):string|null {
  if(typeof value!=='string')return null;try{const url=new URL(value);return ['http:','https:'].includes(url.protocol)?url.href:null;}catch{return null;}
}
export function overlayFeature(row:OverlayFeatureRow):OverlayFeature {
  const properties={...row.properties};
  if(row.definition?.key==='icnf.geoparks')properties.unescoReview={...UNESCO_GEOPARK_REVIEW,
    status:UNESCO_GEOPARK_REVIEW.names.some(name=>name===row.name)?'VERIFIED_AT_REVIEW_DATE':'UNVERIFIED'};
  return {ref:{kind:'SOURCE',sourceId:row.source_id,snapshotId:row.snapshot_id,featureId:row.feature_key},
    name:row.name,layerTitle:row.definition?.title??row.source_label,designation:String(properties.tipo??properties.classifica??properties.protecao??properties.zona_pt??'')||null,
    selectable:row.selectable,bounds:row.bounds,acquiredAt:row.acquired_at.toISOString(),sourceUrl:sourceUrl(row.definition?.url??row.source_url),properties};
}
export async function overlayCatalog(db:DiscoveryDatabase,scanning=false){
  const rows=(await db.query(`SELECT p.id,p.key,p.label,p.adapter_config,p.enabled,p.active_snapshot_id,p.next_refresh_at,o.definition,o.publication_allowed,
    s.acquired_at,s.feature_count,latest.state latest_state,latest.failure
    FROM rockdev.scanning_source_packages p LEFT JOIN rockdev.overlay_sources o ON o.source_id=p.id
    LEFT JOIN rockdev.scanning_source_snapshots s ON s.id=p.active_snapshot_id
    LEFT JOIN LATERAL(SELECT state,failure FROM rockdev.scanning_source_snapshots WHERE source_id=p.id
      ORDER BY created_at DESC,id DESC LIMIT 1) latest ON true
    WHERE ${scanning?'true':'o.source_id IS NOT NULL'} ORDER BY lower(p.label),p.id`)).rows;
  return OverlayCatalogSchema.parse({schemaVersion:1,layers:rows.map(row=>{
    const d=row.definition as IcnfOverlayDefinition|null,permitted=row.publication_allowed!==false;
    const available=permitted&&row.enabled&&row.active_snapshot_id,title=d?.title??row.label;
    return {id:row.id,key:row.key,title,group:d?.group??'CUSTOM',color:d?.color??'#9b59b6',snapshotId:available?row.active_snapshot_id:null,
      status:!permitted?'RIGHTS_REVIEW':!row.enabled?'UNAVAILABLE':!available?(row.latest_state==='PENDING'||!row.latest_state&&row.enabled?'PENDING':'UNAVAILABLE'):
        row.latest_state==='FAILED'||row.next_refresh_at&&row.next_refresh_at<=new Date()?'STALE':'READY',
      failure:row.failure??null,selectable:d?.selectable??true,sourceUrl:sourceUrl(d?.url??row.adapter_config?.url),metadataUrl:d?.metadataUrl??null,
      attribution:d?`ICNF · ${title} · ${row.acquired_at?.toISOString().slice(0,10)??'pending'}`:title,
      license:d?.license??'',acquiredAt:row.acquired_at?.toISOString()??null,sourceDate:d?.sourceDate??null,featureCount:Number(row.feature_count??0),
      tiles:available?`${scanning?'/v2/rockdev/scanning/datasets':'/v1/rockdev/overlays'}/${row.id}/${row.active_snapshot_id}/tiles/{z}/{x}/{y}.mvt`:null};
  })});
}
export async function searchOverlayFeatures(db:DiscoveryDatabase,raw:unknown,scanning=false){
  const q=z.object({sourceId:z.string().uuid().optional(),snapshotId:z.string().uuid().optional(),q:z.string().trim().max(200).default(''),
    cursor:z.string().max(1000).optional(),limit:z.coerce.number().int().min(1).max(100).default(30)}).strict().parse(raw);
  if(q.snapshotId&&!q.sourceId)discoveryFail('overlay_source_required','A snapshot must be bound to its source');
  const rows=(await db.query<OverlayFeatureRow&{cursor:string}>(`SELECT ${overlayFeatureColumns},s.source_id::text||':'||f.feature_key cursor
    FROM ${overlayFeatureTables}
    WHERE ${allowedSource(scanning)} AND p.enabled AND s.state='COMPLETE' AND f.snapshot_id=coalesce($2::uuid,p.active_snapshot_id)
      AND ($1::uuid IS NULL OR s.source_id=$1) AND NOT EXISTS(
        SELECT 1 FROM regexp_split_to_table(rockdev.overlay_search_text($3),'[[:space:]]+') word
        WHERE word<>ALL(ARRAY['','de','da','do','das','dos']) AND position(word IN rockdev.overlay_search_text(
          concat_ws(' ',f.name,p.label,f.properties->>'classifica',f.properties->>'tipo',f.feature_key)))=0)
      AND ($4::text IS NULL OR s.source_id::text||':'||f.feature_key>$4)
    ORDER BY s.source_id::text||':'||f.feature_key LIMIT $5`,[q.sourceId??null,q.snapshotId??null,q.q,q.cursor??null,q.limit+1])).rows;
  const more=rows.length>q.limit,items=rows.slice(0,q.limit);
  return OverlayFeatureListSchema.parse({schemaVersion:1,items:items.map(overlayFeature),nextCursor:more?items.at(-1)!.cursor:null,truncated:more});
}
/** Normalization joins touching polygon pieces within ONE mapped feature.
 * Holes survive. A hash of the exact retained component is the selection ID. */
export async function geologyComponents(db:DiscoveryDatabase,geometry:unknown){
  return (await db.query<{geometry:Buffer;bounds:[number,number,number,number]}>(`WITH components AS (
    SELECT (ST_Dump(ST_UnaryUnion(ST_CollectionExtract(ST_MakeValid(ST_SetSRID(ST_GeomFromGeoJSON($1),4326)),3)))).geom g)
    SELECT ST_AsEWKB(ST_Normalize(g)) geometry,ARRAY[ST_XMin(g),ST_YMin(g),ST_XMax(g),ST_YMax(g)] bounds FROM components
    WHERE NOT ST_IsEmpty(g) ORDER BY ST_AsEWKB(ST_Normalize(g)) LIMIT 1001`,[JSON.stringify(geometry)])).rows.map(row=>({...row,id:sha(row.geometry)}));
}
export type ResolvedOverlayObject={detail:OverlayObjectDetail;geometry:Buffer};
async function detail(db:DiscoveryDatabase,value:OverlayFeature,geometry:Buffer):Promise<ResolvedOverlayObject>{
  // Display only. The exact EWKB above is used for cells and provenance.
  const simplified=(await db.query<{geometry:unknown}>(`WITH shapes AS (
    SELECT tolerance,ST_Transform(ST_SimplifyPreserveTopology(ST_Transform(ST_GeomFromEWKB($1),3857),tolerance),4326) g
    FROM unnest(ARRAY[0,2,10,50,200,1000,5000]) tolerance)
    SELECT ST_AsGeoJSON(g)::jsonb geometry FROM shapes WHERE ST_NPoints(g)<=3000 ORDER BY tolerance LIMIT 1`,[geometry])).rows[0];
  return {geometry,detail:OverlayObjectDetailSchema.parse({...value,geometry:value.selectable?simplified?.geometry??null:null,geometrySha256:sha(geometry)})};
}
export async function resolveOverlayObject(db:DiscoveryDatabase,raw:unknown,geology?:PublishedGeologyService,scanning=false):Promise<ResolvedOverlayObject>{
  const ref=OverlayObjectRefSchema.parse(raw);
  if(ref.kind==='SOURCE'){
    const row=(await db.query<OverlayFeatureRow&{geometry:Buffer}>(`SELECT ${overlayFeatureColumns},ST_AsEWKB(f.geometry) geometry FROM ${overlayFeatureTables}
      WHERE s.source_id=$1 AND s.id=$2 AND f.feature_key=$3 AND s.state='COMPLETE' AND ${allowedSource(scanning)} AND p.enabled`,
      [ref.sourceId,ref.snapshotId,ref.featureId])).rows[0];
    if(!row)discoveryFail('overlay_object_unavailable','The retained object is unavailable or its publication is restricted');
    return detail(db,overlayFeature(row),row.geometry);
  }
  const revision=(await db.query<{revision:string}>('SELECT revision::text FROM rockdev.geology_data_releases WHERE id=$1',[ref.releaseId])).rows[0]?.revision;
  if(!revision)discoveryFail('overlay_geology_release_missing','The retained geology release is unavailable');
  const service=geology??new PublishedGeologyService(db);
  try{
    const release=await service.current(revision),outline=await service.outline(ref.collectionId,ref.featureId,revision);
    const components=await geologyComponents(db,outline.geometry);
    if(components.length>1000)discoveryFail('overlay_geometry_bound','This geology feature has too many components');
    const component=components.find(item=>item.id===ref.componentId);
    if(!component)discoveryFail('overlay_geology_component_missing','The retained geology component is unavailable');
    return detail(db,{ref,name:outline.name,layerTitle:'LNEG geology',designation:null,selectable:true,bounds:component.bounds,
      acquiredAt:release!.packet.observedAt,sourceUrl:'https://geoportal.lneg.pt/',properties:{collectionId:ref.collectionId,featureId:ref.featureId,
        releaseId:ref.releaseId,componentId:ref.componentId}},component.geometry);
  }finally{if(!geology)service.close();}
}
export async function identifyOverlayObjects(db:DiscoveryDatabase,raw:unknown,geology?:PublishedGeologyService,scanning=false){
  const q=OverlayIdentifyRequestSchema.parse(raw),items:OverlayFeature[]=[];
  const rows=(await db.query<OverlayFeatureRow>(`SELECT ${overlayFeatureColumns} FROM ${overlayFeatureTables}
    JOIN jsonb_to_recordset($1::jsonb) selected("sourceId" uuid,"snapshotId" uuid) ON s.id=selected."snapshotId" AND s.source_id=selected."sourceId"
    WHERE ${allowedSource(scanning)} AND p.enabled AND s.state='COMPLETE'
      AND f.geometry && ST_Expand(ST_SetSRID(ST_MakePoint($2,$3),4326),$4/80000.0)
      AND CASE WHEN ST_Dimension(f.geometry)=0 THEN ST_DWithin(f.geometry::geography,ST_SetSRID(ST_MakePoint($2,$3),4326)::geography,$4)
        ELSE ST_Covers(f.geometry,ST_SetSRID(ST_MakePoint($2,$3),4326)) END
    ORDER BY s.source_id,f.feature_key LIMIT 101`,[JSON.stringify(q.layers),...q.coordinate,q.pointToleranceMetres??20])).rows;
  items.push(...rows.slice(0,100).map(overlayFeature));
  let truncated=rows.length>100;
  if(q.geologyRevision){
    const service=geology??new PublishedGeologyService(db);
    try{await service.read(async(snapshot,release)=>{
      const point=await snapshot.forPoint(q.coordinate);
      for(const hit of point.features){
        const components=await geologyComponents(db,hit.geometry);truncated ||= components.length>1000;
        for(const component of components.slice(0,1000)){
          const covers=(await db.query<{covers:boolean}>('SELECT ST_Covers(ST_GeomFromEWKB($1),ST_SetSRID(ST_MakePoint($2,$3),4326)) covers',
            [component.geometry,...q.coordinate])).rows[0]!.covers;
          if(covers)items.push({ref:{kind:'GEOLOGY',releaseId:release.packet.id,collectionId:hit.unit.collectionId,
            featureId:hit.unit.featureId,componentId:component.id},name:hit.unit.name,layerTitle:'LNEG geology',designation:null,selectable:true,
            bounds:component.bounds,acquiredAt:release.packet.observedAt,sourceUrl:'https://geoportal.lneg.pt/',properties:{...hit.unit}});
        }
      }
    },q.geologyRevision);}finally{if(!geology)service.close();}
  }
  return OverlayFeatureListSchema.parse({schemaVersion:1,items,nextCursor:null,truncated});
}
export async function resolveOverlayObjects(db:DiscoveryDatabase,refs:OverlayObjectRef[],scanning=false){
  if(new Set(refs.map(discoveryDigest)).size!==refs.length)discoveryFail('overlay_objects_duplicate','Select each object once');
  const objects:ResolvedOverlayObject[]=[];let bytes=0;
  for(const ref of refs){const value=await resolveOverlayObject(db,ref,undefined,scanning);
    if(!value.detail.selectable)discoveryFail('overlay_object_not_polygon','Only polygon objects can select scan cells');
    bytes+=value.geometry.length;if(bytes>64*1024**2)discoveryFail('overlay_geometry_bound','Select fewer objects per operation');objects.push(value);}
  return objects;
}
export const overlayRequestedCells=(grid:ScannerGrid)=>`requested AS MATERIALIZED (
  SELECT ${gridSql(grid).native("ST_GeomFromEWKB(decode(value,'hex'))")} geometry FROM jsonb_array_elements_text($1::jsonb)
),${selectionCellCtes(grid)}`;
type PreviewBinding={kind:'FRESH'|'MAINTENANCE';selectionId?:string|undefined;expectedRevision?:number|undefined;cellLimit?:number};
async function previewGeometry(db:DiscoveryDatabase,q:PreviewBinding,source:(native:(geometry:string)=>string)=>string,parameter:unknown,objects:OverlayObjectDetail[]){
  const grid=await scannerGrid(db),sql=gridSql(grid),requested=source(sql.native);let kind=q.kind;
  if(q.selectionId){const target=(await db.query<{revision:string;kind:typeof kind;state:string}>(
    'SELECT revision,kind,state FROM rockdev.scanning_selections WHERE id=$1',[q.selectionId])).rows[0];
    if(!target||Number(target.revision)!==q.expectedRevision)discoveryFail('scanning_selection_revision_conflict','The selection changed; refresh before previewing');
    if(target.state!=='DRAFT')discoveryFail('overlay_selection_not_draft','Add objects to a draft before queueing');kind=target.kind;}
  const result=(await db.query<{count:number;added:number;cells:unknown[]}>(`WITH requested AS MATERIALIZED (${requested}),${selectionCellCtes(grid)},eligible AS MATERIALIZED (
    SELECT cell_x,cell_y FROM cells WHERE $2='FRESH' OR EXISTS(SELECT 1 FROM rockdev.scanning_selected_cell_lineage l
      WHERE l.cell_x=cells.cell_x AND l.cell_y=cells.cell_y))
    SELECT (SELECT count(*)::int FROM eligible) count,(SELECT count(*)::int FROM eligible e WHERE NOT EXISTS(
      SELECT 1 FROM rockdev.scanning_selection_cells c WHERE c.selection_id=$3 AND c.cell_x=e.cell_x AND c.cell_y=e.cell_y)) added,
      coalesce((SELECT jsonb_agg(jsonb_build_object('x',cell_x,'y',cell_y,'geometry',${sql.geoJson('cell_x','cell_y')}))
      FROM(SELECT * FROM eligible ORDER BY cell_x,cell_y LIMIT $4) shown),'[]') cells`,[parameter,kind,q.selectionId??null,q.cellLimit??200])).rows[0]!;
  const outsideMainland=!(await db.query(`WITH requested AS MATERIALIZED (${requested}) SELECT 1 FROM rockdev.dgt_reviewed_mainland_boundaries b
    JOIN rockdev.scanning_mainland_fragments f ON f.boundary_id=b.id WHERE b.id=(SELECT id FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1)
    AND EXISTS(SELECT 1 FROM requested WHERE ST_Intersects(f.geometry,requested.geometry)) LIMIT 1`,[parameter])).rowCount;
  return OverlayObjectPreviewSchema.parse({schemaVersion:1,objects,cellCount:result.count,newCellCount:result.added,
    outsideMainland,truncated:result.count>(q.cellLimit??200),cells:result.cells});
}
export async function previewOverlayObjects(db:DiscoveryDatabase,raw:unknown,scanning=false){
  const q=OverlayObjectPreviewRequestSchema.parse(raw),objects=await resolveOverlayObjects(db,q.objects,scanning);
  return previewGeometry(db,q,native=>`SELECT ${native("ST_GeomFromEWKB(decode(value,'hex'))")} geometry FROM jsonb_array_elements_text($1::jsonb)`,
    JSON.stringify(objects.map(o=>o.geometry.toString('hex'))),objects.map(o=>o.detail));
}
export async function previewScanningDataset(db:DiscoveryDatabase,raw:unknown){
  const q=ScanningDatasetPreviewRequestSchema.parse(raw);
  if(q.objects){const {wholeDataset,...objects}=q;return previewOverlayObjects(db,objects,true);}
  const source=q.wholeDataset!;
  const available=await db.query(`SELECT 1 FROM rockdev.scanning_source_packages p
    JOIN rockdev.scanning_source_snapshots s ON s.source_id=p.id LEFT JOIN rockdev.overlay_sources o ON o.source_id=p.id
    WHERE p.id=$1 AND s.id=$2 AND s.state='COMPLETE' AND p.enabled AND ${allowedSource(true)}`,[source.sourceId,source.snapshotId]);
  if(!available.rowCount)discoveryFail('overlay_object_unavailable','The retained dataset is unavailable');
  if((await db.query(`SELECT 1 FROM rockdev.scanning_source_features WHERE snapshot_id=$1 AND ST_Dimension(geometry)<>2 LIMIT 1`,[source.snapshotId])).rowCount)
    discoveryFail('scanning_source_not_polygon','Only polygon datasets can select scan cells');
  return previewGeometry(db,q,native=>`SELECT ${native('geometry')} geometry FROM rockdev.scanning_source_features WHERE snapshot_id=$1`,source.snapshotId,[]);
}
export async function overlayTile(db:DiscoveryDatabase,raw:unknown,scanning=false){
  const p=z.object({sourceId:z.string().uuid(),snapshotId:z.string().uuid(),z:z.coerce.number().int().min(0).max(18),
    x:z.coerce.number().int().nonnegative(),y:z.coerce.number().int().nonnegative()}).strict().parse(raw);
  if(p.x>=2**p.z||p.y>=2**p.z)discoveryFail('overlay_tile_coordinate','Invalid tile coordinate');
  const allowed=await db.query(`SELECT 1 FROM rockdev.scanning_source_packages p LEFT JOIN rockdev.overlay_sources o ON p.id=o.source_id
    JOIN rockdev.scanning_source_snapshots s ON s.source_id=p.id
    WHERE p.id=$1 AND s.id=$2 AND s.state='COMPLETE' AND ${allowedSource(scanning)} AND p.enabled`,[p.sourceId,p.snapshotId]);
  if(!allowed.rowCount)discoveryFail('overlay_object_unavailable','The retained layer is unavailable or its publication is restricted');
  const row=(await db.query<{tile:Buffer;count:number}>(`WITH extent AS(SELECT ST_TileEnvelope($2,$3,$4) box),
    pieces AS MATERIALIZED(SELECT part.feature_key,part.geometry FROM rockdev.overlay_feature_parts part,extent
      WHERE part.snapshot_id=$1 AND part.geometry && box AND ST_Intersects(part.geometry,box) ORDER BY part.feature_key,part.part LIMIT 12001),
    features AS(SELECT pieces.feature_key,string_agg(DISTINCT f.name,'') name,
      ST_AsMVTGeom(ST_SimplifyPreserveTopology(ST_UnaryUnion(ST_Collect(pieces.geometry)),40075016.68557849/power(2,$2)/4096),box,4096,0,true) geom
      FROM pieces JOIN rockdev.scanning_source_features f ON f.snapshot_id=$1 AND f.feature_key=pieces.feature_key,extent
      GROUP BY pieces.feature_key,box)
    SELECT (SELECT count(*)::int FROM pieces) count,coalesce(ST_AsMVT(features,'objects',4096,'geom'),'') tile FROM features`,
    [p.snapshotId,p.z,p.x,p.y])).rows[0]!;
  if(row.count>12000||row.tile.length>2*1024**2)discoveryFail('overlay_tile_bound','Layer detail exceeds the tile budget; zoom in or disable layers');
  return row.tile;
}

import {z} from 'zod';
import {OverlayCatalogV2Schema,OverlayLayerV2Schema,OverlaySourceBindingSchema,OVERLAY_DETAIL_LEVELS,type OverlaySourceBinding} from '@topomare/rockdev-contracts';
import {discoveryFail,type DiscoveryDatabase} from './discovery-support.js';

export async function displaySourceHealth(db:DiscoveryDatabase,bindings:OverlaySourceBinding[]){
  let allowed=true,stale=false;
  for(const binding of bindings){
    if(binding.kind==='LAND'){
      const r=(await db.query(`SELECT enabled,active_release_id,state,next_refresh_at FROM rockdev.land_data_sources WHERE key=$1`,[binding.key])).rows[0];
      allowed&&=!!r?.enabled;stale||=r?.active_release_id!==binding.releaseId||r?.state!=='READY'||r?.next_refresh_at<=new Date();
    }else if(binding.kind==='SOURCE'){
      const r=(await db.query(`SELECT p.enabled,o.publication_allowed,p.active_snapshot_id,p.next_refresh_at,s.state,
        EXISTS(SELECT 1 FROM rockdev.scanning_source_snapshots newer WHERE newer.source_id=p.id AND newer.created_at>s.created_at AND newer.state='FAILED') failed
        FROM rockdev.scanning_source_packages p JOIN rockdev.overlay_sources o ON o.source_id=p.id
        JOIN rockdev.scanning_source_snapshots s ON s.source_id=p.id AND s.id=$2 WHERE p.id=$1`,[binding.sourceId,binding.snapshotId])).rows[0];
      allowed&&=!!r?.enabled&&!!r?.publication_allowed&&r?.state==='COMPLETE';stale||=r?.active_snapshot_id!==binding.snapshotId||r?.failed||r?.next_refresh_at<=new Date();
    }else{
      const r=(await db.query('SELECT revision::text FROM rockdev.geology_data_releases WHERE id=$1',[binding.releaseId])).rows[0];
      allowed&&=r?.revision===binding.revision;
      const active=(await db.query('SELECT release_id FROM rockdev.geology_data_activations ORDER BY sequence DESC LIMIT 1')).rows[0];stale||=active?.release_id!==binding.releaseId;
    }
  }
  return {allowed,stale};
}
export async function overlayDisplayCatalog(db:DiscoveryDatabase){
  const rows=(await db.query(`SELECT r.*,a.failure FROM rockdev.overlay_display_activation a JOIN rockdev.overlay_display_releases r ON r.id=a.release_id ORDER BY r.descriptor->>'key'`)).rows;
  const layers=[];
  for(const row of rows){
    const bindings=OverlaySourceBindingSchema.array().max(32).parse(row.source_bindings),health=await displaySourceHealth(db,bindings);
    const layer=OverlayLayerV2Schema.parse(row.descriptor);
    layers.push({...layer,status:!health.allowed?'UNAVAILABLE':row.failure||health.stale?'STALE':'READY',
      failure:row.failure??null,tiles:health.allowed?layer.tiles:null});
  }
  return OverlayCatalogV2Schema.parse({schemaVersion:2,layers});
}
const Tile=z.object({sourceId:z.string().uuid(),releaseId:z.string().uuid(),z:z.coerce.number().int().min(0).max(18),
  x:z.coerce.number().int().nonnegative(),y:z.coerce.number().int().nonnegative()}).strict();
// Expose the tile bounds to the planner. A materialized box hides its extent,
// making a world tile scan every detail level through the spatial index.
// At coarse detail, scan that band's index first. OFFSET 0 keeps the broad
// spatial predicate from scanning millions of entries in unrelated bands.
// Detailed views retain the spatial path for their small bounding boxes.
export const DISPLAY_TILE_SQL=`WITH box AS NOT MATERIALIZED(SELECT ST_TileEnvelope($2,$3,$4) g),
  input AS MATERIALIZED(SELECT category,rock_type_ids,mixed,kind,geometry FROM
    (SELECT category,rock_type_ids,mixed,kind,geometry FROM rockdev.overlay_display_parts
      WHERE release_id=$1 AND zoom_band=$5 OFFSET 0) band,box WHERE $5<=5 AND geometry&&box.g
    UNION ALL SELECT category,rock_type_ids,mixed,kind,geometry FROM rockdev.overlay_display_parts,box
      WHERE $5>5 AND release_id=$1 AND zoom_band=$5 AND geometry&&box.g LIMIT 30001),
  clipped AS MATERIALIZED(SELECT category,rock_type_ids,mixed,kind,ST_Intersection(geometry,box.g) g FROM input,box WHERE (SELECT count(*) FROM input)<=30000),
  input_budget AS(SELECT coalesce(sum(ST_NPoints(g)),0)::int vertices FROM clipped),
  grouped AS(SELECT category,rock_type_ids,mixed,kind,ST_UnaryUnion(ST_Collect(g)) g FROM clipped
    WHERE (SELECT vertices FROM input_budget)<=200000 GROUP BY category,rock_type_ids,mixed,kind),
  budget AS(SELECT CASE WHEN (SELECT vertices FROM input_budget)>200000 THEN 200001 ELSE coalesce(sum(ST_NPoints(g)),0)::int END vertices FROM grouped),
  tile AS(SELECT category,array_to_string(rock_type_ids,',') "rockTypeIds",mixed,kind,
    ST_AsMVTGeom(grouped.g,box.g,4096,0,true) geom FROM grouped,box WHERE NOT ST_IsEmpty(grouped.g) AND (SELECT vertices FROM budget)<=$6)
  SELECT (SELECT count(*)::int FROM input) parts,(SELECT vertices FROM budget) vertices,
    coalesce((SELECT ST_AsMVT(tile,'objects',4096,'geom') FROM tile WHERE geom IS NOT NULL),'') tile`;
/** Every response is a complete layer at the selected detail. Budget pressure
 * chooses a coarser complete derivation; it never truncates the feature list. */
export async function overlayDisplayTile(db:DiscoveryDatabase,raw:unknown,query:unknown={},validate=true){
  const p=Tile.parse(raw),q=z.object({detail:z.coerce.number().int().min(0).max(18).optional(),
    budget:z.coerce.number().int().min(128).max(100000).default(50000)}).strict().parse(query);
  if(p.x>=2**p.z||p.y>=2**p.z)discoveryFail('overlay_tile_coordinate','Invalid display tile coordinate');
  if(validate){
    const row=(await db.query('SELECT source_bindings FROM rockdev.overlay_display_releases WHERE id=$1 AND layer_id=$2',[p.releaseId,p.sourceId])).rows[0];
    if(!row||!(await displaySourceHealth(db,OverlaySourceBindingSchema.array().parse(row.source_bindings))).allowed)
      discoveryFail('overlay_object_unavailable','Display release is no longer permitted');
  }
  const levels=OVERLAY_DETAIL_LEVELS.filter(n=>n<=Math.min(p.z,q.detail??p.z)).reverse();
  for(const detail of levels){
    const result=(await db.query<{parts:number;vertices:number;tile:Buffer}>(DISPLAY_TILE_SQL,[p.releaseId,p.z,p.x,p.y,detail,q.budget])).rows[0]!;
    if(result.parts<=30000&&result.vertices<=q.budget&&result.tile.length<=2*1024**2)return {bytes:result.tile,detail};
  }
  discoveryFail('overlay_display_bound','Complete overview exceeds the requested display budget');
}

import type {PoolClient} from 'pg';
import * as C from '@topomare/rockdev-contracts';
type Db=Pick<PoolClient,'query'>;
export async function pathPromotionStates(db:Db,ids:string[]){
 const rows=(await db.query<{segment_id:string;published_revision:string;revision:string;state:string|null;detail:{reason?:string}|null}>(`SELECT b.segment_id,b.published_revision::text,s.revision::text,m.state,m.detail
  FROM rockdev.path_osm_bindings b JOIN rockdev.path_network_sections s ON s.segment_id=b.segment_id
  LEFT JOIN rockdev.shared_approach_runtime_state active ON active.singleton
  LEFT JOIN rockdev.path_osm_snapshot_matches m ON m.release_id=active.network_release_id AND m.segment_id=b.segment_id AND m.origin=b.origin AND m.published_revision=b.published_revision
   AND EXISTS(SELECT 1 FROM rockdev.dataset_refresh_publications p WHERE p.action='PUBLISH' AND p.receipt->'activation'->'geographic'->>'approachReleaseId'=active.network_release_id)
  WHERE b.segment_id=ANY($1::uuid[]) AND b.origin='https://www.openstreetmap.org'`,[ids])).rows;
 return new Map(rows.map(row=>[row.segment_id,{backing:row.published_revision!==row.revision?'ROCKDEV' as const:row.state==='VERIFIED'?'OSM' as const:'AWAITING_REFRESH' as const,
  ...(row.state==='CHANGED'||row.state==='MISSING'?{networkIssue:row.detail?.reason??'The OSM path needs reconciliation.'}:{})}]));
}
export async function decorateTrailPromotion(db:Db,record:C.TrailRecord){
 if(!record.sections)return record;const states=await pathPromotionStates(db,record.sections.flatMap(s=>s.mode==='FREE'&&s.path?[s.path.segmentId]:[]));
 return {...record,sections:record.sections.map(s=>s.mode==='FREE'&&s.path?{...s,...states.get(s.path.segmentId)}:s)};
}
export function trailFullyPromoted(record:C.TrailRecord){return !!record.sections?.length&&record.sections.every(s=>s.mode==='FOLLOW'||s.backing==='OSM');}

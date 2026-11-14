import {RockdevUndrawnProblemSchema,type RockdevUndrawnProblem} from '@topomare/rockdev-contracts';
import type {DiscoveryDatabase} from './discovery-support.js';
/** Problems in the local table. With the shared climbing owner, `ownerShadows:false` leaves out the
 * local copies of owner problems: those are never marked drawn, so they would list drawn problems as undrawn. */
export async function undrawnProblems(db:DiscoveryDatabase,placeIds?:string[],problemId?:string,options:{ownerShadows?:boolean}={}):Promise<RockdevUndrawnProblem[]>{
 const rows=(await db.query(`SELECT jsonb_build_object('problemId',p.id,'boulderId',p.boulder_id,'containerPlaceId',p.container_place_id,
  'name',p.name,'description',p.description,'grade',p.grade,'revision',p.revision,'updatedAt',p.updated_at,'archived',p.archived_at IS NOT NULL) record
 FROM rockdev.undrawn_problems p WHERE p.drawing_document_id IS NULL AND ($1::uuid[] IS NULL OR
  coalesce(p.boulder_id,p.container_place_id) IS NULL OR coalesce(p.boulder_id,p.container_place_id)=ANY($1::uuid[]))
  AND ($2::uuid IS NULL OR p.id=$2)
  AND ($3::boolean OR NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache owner WHERE owner.id=p.id::text))
  ORDER BY p.id LIMIT 50001`,[placeIds??null,problemId??null,options.ownerShadows??true])).rows;
 if(rows.length>50000)throw Error('Too many problems for one saved workspace');
 return rows.map(row=>RockdevUndrawnProblemSchema.parse(row.record));
}
/** Owner problems with no active drawing on a kept photo: the same set the offline workspace carries. */
export async function ownerUndrawnProblems(db:DiscoveryDatabase,placeIds?:string[],problemId?:string):Promise<RockdevUndrawnProblem[]>{
 const rows=(await db.query(`SELECT jsonb_build_object('problemId',p.id,
  'boulderId',coalesce(p.record#>>'{climb,rockId}',CASE WHEN parent.record->>'kind'='BOULDER' THEN p.record->>'parentId' END),
  'containerPlaceId',CASE WHEN p.record#>>'{climb,rockId}' IS NULL AND parent.record->>'kind' IS DISTINCT FROM 'BOULDER' THEN p.record->>'parentId' END,
  'name',p.record->>'name','description',coalesce(p.record->>'description',''),'grade',p.record#>>'{grade,value}',
  'revision',p.revision,'updatedAt',p.updated_at,'archived',p.record->>'stage'='ARCHIVED') record
 FROM rockdev.climbing_cache p LEFT JOIN rockdev.climbing_cache parent ON parent.id=p.record->>'parentId'
 WHERE p.available AND p.record->>'kind' IN('PROBLEM','ROUTE','PITCH') AND coalesce(p.record->>'name','')<>''
  AND ($1::text[] IS NULL OR p.record->>'parentId'=ANY($1::text[]) OR p.record#>>'{climb,rockId}'=ANY($1::text[]) OR EXISTS(SELECT 1 FROM rockdev.climbing_cache route WHERE route.id=ANY($1::text[]) AND route.available AND route.record->>'kind'='ROUTE' AND route.record#>'{route,pitchIds}' ? p.id)) AND ($2::text IS NULL OR p.id=$2)
  AND NOT EXISTS(SELECT 1 FROM rockdev.topo_lines line JOIN rockdev.drawing_documents drawing ON drawing.id=line.drawing_document_id
   JOIN rockdev.protected_photos photo ON photo.id=drawing.photo_id
   WHERE line.canonical_problem_id=p.id AND line.state='ACTIVE' AND photo.deleted_at IS NULL)
 ORDER BY p.id LIMIT 50001`,[placeIds??null,problemId??null])).rows;
 if(rows.length>50000)throw Error('Too many problems for one saved workspace');
 return rows.map(row=>RockdevUndrawnProblemSchema.parse(row.record));
}

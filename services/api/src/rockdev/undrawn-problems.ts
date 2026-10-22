import {RockdevUndrawnProblemSchema,type RockdevUndrawnProblem} from '@topomare/rockdev-contracts';
import type {DiscoveryDatabase} from './discovery-support.js';
export async function undrawnProblems(db:DiscoveryDatabase,placeIds?:string[],problemId?:string):Promise<RockdevUndrawnProblem[]>{
 const rows=(await db.query(`SELECT jsonb_build_object('problemId',p.id,'boulderId',p.boulder_id,'containerPlaceId',p.container_place_id,
  'name',p.name,'description',p.description,'grade',p.grade,'revision',p.revision,'updatedAt',p.updated_at,'archived',p.archived_at IS NOT NULL) record
 FROM rockdev.undrawn_problems p WHERE p.drawing_document_id IS NULL AND ($1::uuid[] IS NULL OR
  coalesce(p.boulder_id,p.container_place_id) IS NULL OR coalesce(p.boulder_id,p.container_place_id)=ANY($1::uuid[]))
  AND ($2::uuid IS NULL OR p.id=$2) ORDER BY p.id LIMIT 50001`,[placeIds??null,problemId??null])).rows;
 if(rows.length>50000)throw Error('Too many problems for one saved workspace');
 return rows.map(row=>RockdevUndrawnProblemSchema.parse(row.record));
}

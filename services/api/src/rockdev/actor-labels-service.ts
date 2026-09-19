import {RockdevActorLabelsRequestSchema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {HttpPlatformActorLabels} from '../platform-actor-labels.js';

/** RockDev reveals labels only for actors already referenced by visible places. */
export class RockdevActorLabelsService {
  constructor(private readonly db:DatabasePool,private readonly platform:HttpPlatformActorLabels){}
  async lookup(rawIds:string[]){
    const {ids}=RockdevActorLabelsRequestSchema.parse({ids:[...new Set(rawIds)]});
    if(!ids.length)return [];
    const found=await this.db.query<{id:string}>(`SELECT DISTINCT referenced.id FROM (
      SELECT unnest(ARRAY[created_by,last_human_editor_id]) id
      FROM rockdev.development_place_containers
      WHERE tombstoned_at IS NULL AND (created_by=ANY($1::uuid[]) OR last_human_editor_id=ANY($1::uuid[]))
      UNION ALL
      SELECT unnest(ARRAY[created_by,last_human_editor_id]) id
      FROM rockdev.boulders
      WHERE place_epoch=2 AND tombstoned_at IS NULL
        AND (created_by=ANY($1::uuid[]) OR last_human_editor_id=ANY($1::uuid[]))
    ) referenced WHERE referenced.id=ANY($1::uuid[])`,[ids]);
    return this.platform.lookup(found.rows.map(row=>row.id));
  }
}

import {createHash} from 'node:crypto';
import {canonicalJson,ROCKDEV_POI_CATEGORIES,DEFAULT_ROCKDEV_POI_CATEGORIES,RockdevMapPreferencesPatchSchema,
  RockdevMapPreferencesSchema,type RockdevPoiCategory} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';

export class MapPreferencesConflict extends Error {}
export class MapPreferencesService {
  constructor(private readonly pool:DatabasePool){}
  async read(actor:string,database:Pick<DatabasePool,'query'>=this.pool){
    const rows=(await database.query<{category:RockdevPoiCategory;enabled:boolean}>(
      'SELECT category,enabled FROM rockdev.map_poi_preferences WHERE actor_user_id=$1',[actor])).rows;
    const values=new Map(rows.map(row=>[row.category,row.enabled]));
    return RockdevMapPreferencesSchema.parse({schemaVersion:1,actorId:actor,
      categories:ROCKDEV_POI_CATEGORIES.filter(category=>values.get(category)??DEFAULT_ROCKDEV_POI_CATEGORIES.includes(category))});
  }
  async patch(actor:string,input:unknown){
    const command=RockdevMapPreferencesPatchSchema.parse(input),sha=createHash('sha256').update(canonicalJson(command)).digest('hex');
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:map-preferences:'||$1,0))",[actor]);
      const previous=(await client.query<{request_sha256:string}>(
        'SELECT request_sha256 FROM rockdev.map_preference_events WHERE actor_user_id=$1 AND mutation_id=$2',[actor,command.mutationId])).rows[0];
      if(previous&&previous.request_sha256!==sha)throw new MapPreferencesConflict('This preference change ID already binds different settings');
      if(!previous){
        await client.query('INSERT INTO rockdev.map_preference_events(actor_user_id,mutation_id,request_sha256,categories) VALUES($1,$2,$3,$4::jsonb)',
          [actor,command.mutationId,sha,JSON.stringify(command.categories)]);
        for(const [category,enabled] of Object.entries(command.categories))await client.query(`INSERT INTO rockdev.map_poi_preferences(actor_user_id,category,enabled,mutation_id)
          VALUES($1,$2,$3,$4) ON CONFLICT(actor_user_id,category) DO UPDATE SET enabled=EXCLUDED.enabled,mutation_id=EXCLUDED.mutation_id`,
          [actor,category,enabled,command.mutationId]);
      }
      // Return current values even for an old retry; never replay that old edit.
      const result=await this.read(actor,client);await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
}

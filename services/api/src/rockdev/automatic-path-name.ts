import type {PoolClient} from 'pg';
import type {ApproachCoordinate} from '@topomare/rockdev-contracts';
type Db=Pick<PoolClient,'query'>;
export async function automaticPathName(db:Db,kind:'TRAIL'|'APPROACH'|'PARKING',id:string,sectors:string[]=[],coordinate?:ApproachCoordinate){
 const row=(await db.query<{name:string}>(`SELECT rockdev.automatic_path_name($1,$2,$3::uuid[],
  CASE WHEN $4::float8 IS NULL THEN NULL ELSE public.ST_SetSRID(public.ST_Point($4,$5),4326) END) name`,[kind,id,sectors,coordinate?.[0]??null,coordinate?.[1]??null])).rows[0]!;
 return row.name;
}
export async function retainedAutomaticName(db:Db,kind:'TRAIL'|'APPROACH'|'PARKING',id:string){
 return (await db.query<{generated_name:string}>('SELECT generated_name FROM rockdev.automatic_path_names WHERE kind=$1 AND record_id=$2',[kind,id])).rows[0]?.generated_name;
}

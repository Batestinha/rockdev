import type {PoolClient} from 'pg';
import type {ApproachCoordinate} from '@topomare/rockdev-contracts';
type Db=Pick<PoolClient,'query'>;
export async function automaticPathName(db:Db,kind:'TRAIL'|'APPROACH'|'PARKING',id:string,sectors:string[]=[],coordinate?:ApproachCoordinate,parkingId?:string|null){
 if(kind==='APPROACH'&&parkingId){
  const parking=(await db.query<{name:string}>(`SELECT name FROM rockdev.access_parkings WHERE id=$1 AND tombstoned_at IS NULL AND nullif(btrim(name),'') IS NOT NULL`,[parkingId])).rows[0];
  if(parking){
   await db.query(`SELECT pg_advisory_xact_lock(hashtextextended('rockdev:auto-name:APPROACH:'||$1::text,0))`,[id]);
   const retained=await retainedAutomaticName(db,kind,id);if(retained)return retained;
   const sector=(await db.query<{id:string;name:string}>(`SELECT id,name FROM rockdev.development_place_containers WHERE id=ANY($1::uuid[]) AND kind='SECTOR' AND tombstoned_at IS NULL ORDER BY array_position($1::uuid[],id),id LIMIT 1`,[sectors])).rows[0];
   const scope=`sector:${sector?.id??'unassigned'}:parking:${parkingId}`,prefix=`${(sector?.name??'Unassigned sector').trim().slice(0,100)} approach ${parking.name.trim().slice(0,100)}`;
   const ordinal=Number((await db.query<{ordinal:string}>(`INSERT INTO rockdev.automatic_path_name_counters(kind,scope_key,next_ordinal) VALUES('APPROACH',$1,2) ON CONFLICT(kind,scope_key) DO UPDATE SET next_ordinal=rockdev.automatic_path_name_counters.next_ordinal+1 RETURNING next_ordinal-1 ordinal`,[scope])).rows[0]!.ordinal);
   const name=`${prefix} ${ordinal}`;await db.query(`INSERT INTO rockdev.automatic_path_names(kind,record_id,scope_key,prefix,ordinal,generated_name) VALUES('APPROACH',$1,$2,$3,$4,$5)`,[id,scope,prefix,ordinal,name]);return name;
  }
 }
 const row=(await db.query<{name:string}>(`SELECT rockdev.automatic_path_name($1,$2,$3::uuid[],
  CASE WHEN $4::float8 IS NULL THEN NULL ELSE public.ST_SetSRID(public.ST_Point($4,$5),4326) END) name`,[kind,id,sectors,coordinate?.[0]??null,coordinate?.[1]??null])).rows[0]!;
 return row.name;
}
export async function retainedAutomaticName(db:Db,kind:'TRAIL'|'APPROACH'|'PARKING',id:string){
 return (await db.query<{generated_name:string}>('SELECT generated_name FROM rockdev.automatic_path_names WHERE kind=$1 AND record_id=$2',[kind,id])).rows[0]?.generated_name;
}

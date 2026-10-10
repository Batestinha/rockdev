import {createHash} from 'node:crypto';
import {canonicalJson,RockdevMapAppearanceV1Schema,RockdevMapAppearanceUpdateV1Schema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';

type Row={revision:number;region_color:string;area_color:string;sector_color:string;updated_at:Date;actor_user_id:string|null;request_sha256:string|null};
const policy=(row:Row)=>RockdevMapAppearanceV1Schema.parse({schemaVersion:1,revision:row.revision,
  containerColors:{REGION:row.region_color,AREA:row.area_color,SECTOR:row.sector_color},
  updatedAt:row.updated_at.toISOString(),updatedBy:row.actor_user_id});
export class RockdevMapAppearanceError extends Error {
  constructor(readonly code:'revision_conflict'|'idempotency_conflict',message:string){super(message);}
}
export class RockdevMapAppearanceService {
  constructor(private readonly pool:DatabasePool){}
  async read(){return policy((await this.pool.query<Row>('SELECT * FROM rockdev.map_appearance_revisions ORDER BY revision DESC LIMIT 1')).rows[0]!);}
  async update(actor:string,input:unknown){
    const request=RockdevMapAppearanceUpdateV1Schema.parse(input),sha=createHash('sha256').update(canonicalJson(request)).digest('hex');
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:map-appearance',0))");
      const previous=(await client.query<Row>('SELECT * FROM rockdev.map_appearance_revisions WHERE actor_user_id=$1 AND mutation_id=$2',[actor,request.mutationId])).rows[0];
      if(previous){
        if(previous.request_sha256!==sha)throw new RockdevMapAppearanceError('idempotency_conflict','This color change ID was already used for different settings');
        const result=policy(previous);await client.query('COMMIT');return result;
      }
      const current=(await client.query<Row>('SELECT * FROM rockdev.map_appearance_revisions ORDER BY revision DESC LIMIT 1')).rows[0]!;
      if(current.revision!==request.expectedRevision)throw new RockdevMapAppearanceError('revision_conflict','Container colors changed; reload before saving');
      const colors=request.containerColors;
      const row=(await client.query<Row>(`INSERT INTO rockdev.map_appearance_revisions
        (revision,region_color,area_color,sector_color,actor_user_id,mutation_id,request_sha256)
        VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING *`,[current.revision+1,colors.REGION,colors.AREA,colors.SECTOR,actor,request.mutationId,sha])).rows[0]!;
      const result=policy(row);await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
}

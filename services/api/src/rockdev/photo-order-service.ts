import {createHash} from 'node:crypto';
import {BoulderPhotoOrderSchema,BoulderPhotoOrderMutationSchema,UuidSchema,canonicalJson} from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../database.js';
import type {AccessService} from '../access-service.js';
import {RockdevPhotoPolicyError} from './photo-service.js';

export class BoulderPhotoOrderService{
  constructor(private readonly pool:DatabasePool,private readonly access:AccessService){}
  private async available(client:PoolClient,boulderId:string){
    const result=await client.query(`SELECT id FROM rockdev.boulders WHERE id=$1 AND place_epoch=2
      AND tombstoned_at IS NULL AND archived_at IS NULL AND NOT rockdev.product_place_is_quarantined(NULL,id)`,[boulderId]);
    if(!result.rowCount)throw new RockdevPhotoPolicyError('boulder_not_found','Boulder is unavailable');
  }
  private async readWith(client:PoolClient,boulderId:string,canReorder:boolean){
    const row=(await client.query(`SELECT coalesce(o.revision,1)::float8 revision,
      coalesce((SELECT jsonb_agg(photo_id ORDER BY position) FROM rockdev.boulder_photo_sequence WHERE boulder_id=$1),'[]') photo_ids,
      coalesce(n.revision,0)::float8 numbering_revision,
      coalesce(n.revision<>s.numbering_revision,n.revision>0,false) pending
      FROM rockdev.boulders b LEFT JOIN rockdev.boulder_photo_orders o ON o.boulder_id=b.id
      LEFT JOIN rockdev.boulder_numbering_state n ON n.boulder_id=b.id
      LEFT JOIN rockdev.boulder_presentation_snapshots s ON s.id=n.presentation_id WHERE b.id=$1`,[boulderId])).rows[0]!;
    return BoulderPhotoOrderSchema.parse({schemaVersion:1,boulderId,revision:row.revision,photoIds:row.photo_ids,
      numberingRevision:row.numbering_revision,numberingPending:row.pending,canReorder});
  }
  async read(actor:string,id:string){
    const boulderId=UuidSchema.parse(id),client=await this.pool.connect();
    try{await this.available(client,boulderId);
      const decision=await this.access.check({userId:actor,applicationKey:'rockdev',permissionKey:'rockdev.topo.draw'});
      return await this.readWith(client,boulderId,decision.allowed);
    }finally{client.release();}
  }
  async reorder(actorInput:string,id:string,raw:unknown){
    const actor=UuidSchema.parse(actorInput),boulderId=UuidSchema.parse(id),input=BoulderPhotoOrderMutationSchema.parse(raw);
    const decision=await this.access.check({userId:actor,applicationKey:'rockdev',permissionKey:'rockdev.topo.draw'});
    if(!decision.allowed)throw new RockdevPhotoPolicyError('permission_denied','Editing permission is required','rockdev.topo.draw',decision.reason);
    const hash=createHash('sha256').update(canonicalJson({actor,boulderId,...input})).digest('hex'),client=await this.pool.connect();
    try{await client.query('BEGIN');await this.available(client,boulderId);
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['photo-order-mutation:'+input.mutationId]);
      const prior=(await client.query('SELECT request_sha256,response FROM rockdev.boulder_photo_order_mutations WHERE mutation_id=$1',[input.mutationId])).rows[0];
      if(prior){if(prior.request_sha256!==hash)throw new RockdevPhotoPolicyError('idempotency_conflict','This change was already used for another photo order');
        await client.query('COMMIT');return BoulderPhotoOrderSchema.parse(prior.response);}
      await client.query('INSERT INTO rockdev.boulder_photo_orders(boulder_id) VALUES($1) ON CONFLICT DO NOTHING',[boulderId]);
      const locked=(await client.query('SELECT revision,photo_ids FROM rockdev.boulder_photo_orders WHERE boulder_id=$1 FOR UPDATE',[boulderId])).rows[0]!;
      const before=await this.readWith(client,boulderId,true);
      if(Number(locked.revision)!==input.expectedRevision||canonicalJson([...input.photoIds].sort())!==canonicalJson([...before.photoIds].sort()))
        throw new RockdevPhotoPolicyError('archive_conflict','The photos changed. Refresh their order and try again.');
      if(canonicalJson(before.photoIds)!==canonicalJson(input.photoIds)){
        // Retain archived slots for restoration; all active photos lead the order.
        const retained=(locked.photo_ids as string[]).filter(photo=>!input.photoIds.includes(photo));
        await client.query('UPDATE rockdev.boulder_photo_orders SET photo_ids=$2,revision=revision+1 WHERE boulder_id=$1',[boulderId,[...input.photoIds,...retained]]);
        await client.query('SELECT rockdev.refresh_boulder_numbering($1)',[boulderId]);
        await client.query("SELECT set_config('rockdev.human_actor_id',$1,true)",[actor]);
        await client.query('UPDATE rockdev.boulders SET aggregate_revision=aggregate_revision+1 WHERE id=$1',[boulderId]);
        await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
          VALUES($1,'rockdev.boulder.photos.reordered','boulder',$2,$3::jsonb)`,[actor,boulderId,JSON.stringify({mutationId:input.mutationId,photoIds:input.photoIds})]);
      }
      const response=await this.readWith(client,boulderId,true);
      await client.query(`INSERT INTO rockdev.boulder_photo_order_mutations(mutation_id,boulder_id,actor_user_id,request_sha256,response)
        VALUES($1,$2,$3,$4,$5::jsonb)`,[input.mutationId,boulderId,actor,hash,JSON.stringify(response)]);
      await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
  }
}

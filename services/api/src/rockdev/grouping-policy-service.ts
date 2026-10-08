import {createHash,randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import {canonicalJson,RockdevGroupingPolicyPreviewRequestV1Schema,RockdevGroupingPolicyPreviewV1Schema,
  RockdevGroupingPolicyApplyRequestV1Schema,RockdevGroupingPolicyApplyResponseV1Schema,
  type RockdevGroupingChangesV1} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {readGroupingPolicy,reconcilePlaceGroups} from './place-grouping.js';

export class RockdevGroupingPolicyError extends Error {
  constructor(readonly code:'revision_conflict'|'preview_stale'|'idempotency_conflict'|'grouping_scope_too_large',message:string){super(message);}
}
type StateRow={id:string;kind:'BOULDER'|'SECTOR'|'AREA'|'REGION';parent_id:string|null;aggregate_revision:string;geometry_revision:string};
type AccessStateRow={kind:string;identity:string;revision:string;state_sha256:string};
type GroupingState={places:StateRow[];access:AccessStateRow[]};
const sha=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
async function state(client:PoolClient):Promise<GroupingState>{
  const rows=(await client.query<StateRow>(`SELECT * FROM (
    SELECT id,'BOULDER'::text kind,parent_place_id parent_id,aggregate_revision::text,geometry_revision::text
    FROM rockdev.boulders WHERE place_epoch=2 AND archived_at IS NULL AND tombstoned_at IS NULL
    UNION ALL SELECT id,kind::text,parent_id,aggregate_revision::text,geometry_revision::text
    FROM rockdev.development_place_containers WHERE kind IN ('SECTOR','AREA','REGION') AND tombstoned_at IS NULL
  ) places ORDER BY kind,id LIMIT 40001`)).rows;
  if(rows.length>40000)throw new RockdevGroupingPolicyError('grouping_scope_too_large','Grouping exceeds the supported place count');
  const accessAvailable=(await client.query<{present:boolean}>(
    `SELECT to_regclass('rockdev.shared_approaches') IS NOT NULL present`)).rows[0]!.present;
  const access=accessAvailable?(await client.query<AccessStateRow>(`
    SELECT * FROM (
      SELECT 'APPROACH' kind,id::text identity,record_revision::text revision,
        rockdev.canonical_json_sha256(payload) state_sha256 FROM rockdev.shared_approaches
      UNION ALL
      SELECT 'OWNER',approach_id::text||':'||sector_id::text||':'||path_id::text,
        membership_revision::text,rockdev.canonical_json_sha256(jsonb_build_object(
          'preferenceTier',preference_tier,'retiredAt',retired_at,'retirementKind',retirement_kind)) FROM rockdev.shared_approach_owners
      UNION ALL
      SELECT 'PARKING_LINK',link.parking_id::text||':'||link.place_id::text,
        parking.aggregate_revision::text,rockdev.canonical_json_sha256(jsonb_build_object(
          'linkedBy',link.linked_by,'parkingRetiredAt',parking.tombstoned_at))
        FROM rockdev.access_parking_place_links link JOIN rockdev.access_parkings parking ON parking.id=link.parking_id
      UNION ALL
      SELECT 'PARKING_SUPPRESSION',parking_id::text||':'||place_id::text,'1',
        rockdev.canonical_json_sha256(jsonb_build_object('mutationId',mutation_id))
        FROM rockdev.current_access_parking_link_suppressions
      UNION ALL
      SELECT 'PREFERENCE',sector_id::text,revision::text,
        rockdev.canonical_json_sha256(jsonb_build_object('revision',revision)) FROM rockdev.sector_approach_preferences
    ) access_state ORDER BY kind,identity LIMIT 50001`)).rows:[];
  if(access.length>50000)throw new RockdevGroupingPolicyError('grouping_scope_too_large','Grouping access exceeds the supported record count');
  return {places:rows,access};
}
function changes(before:StateRow[],after:StateRow[]):RockdevGroupingChangesV1{
  const prior=new Map(before.map(row=>[row.id,row])),next=new Map(after.map(row=>[row.id,row]));
  const result:RockdevGroupingChangesV1={SECTOR:{created:0,retired:0,movedMembers:0},AREA:{created:0,retired:0,movedMembers:0},REGION:{created:0,retired:0,movedMembers:0}};
  for(const row of before)if(row.kind!=='BOULDER'&&!next.has(row.id))result[row.kind].retired++;
  for(const row of after){
    if(row.kind!=='BOULDER'&&!prior.has(row.id))result[row.kind].created++;
    if(row.kind!=='REGION'&&row.parent_id!==prior.get(row.id)?.parent_id){
      const parentKind=row.kind==='BOULDER'?'SECTOR':row.kind==='SECTOR'?'AREA':'REGION';
      result[parentKind].movedMembers++;
    }
  }
  return result;
}
export class RockdevGroupingPolicyService {
  constructor(private readonly pool:DatabasePool){}
  read(){return readGroupingPolicy(this.pool);}
  async preview(actor:string,input:unknown){
    const request=RockdevGroupingPolicyPreviewRequestV1Schema.parse(input),client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const policy=await readGroupingPolicy(client);
      if(policy.revision!==request.expectedRevision)throw new RockdevGroupingPolicyError('revision_conflict','Grouping distances changed; reload before previewing');
      const before=await state(client);
      if(canonicalJson(policy.distances)!==canonicalJson(request.distances))await reconcilePlaceGroups(client,actor,randomUUID(),request.distances);
      const after=await state(client);
      const result=RockdevGroupingPolicyPreviewV1Schema.parse({schemaVersion:1,...request,stateSha256:sha(before),changes:changes(before.places,after.places)});
      // Run the real reconciler, retaining no preview identities or changes.
      await client.query('ROLLBACK');return result;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
  async apply(actor:string,input:unknown){
    const request=RockdevGroupingPolicyApplyRequestV1Schema.parse(input),requestSha=sha(request),client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended('rockdev:physical-place-groups',0))");
      const receipt=(await client.query<{request_sha256:string;response:unknown}>(
        'SELECT request_sha256,response FROM rockdev.geographic_grouping_policy_revisions WHERE actor_user_id=$1 AND mutation_id=$2',[actor,request.mutationId])).rows[0];
      if(receipt){
        if(receipt.request_sha256!==requestSha)throw new RockdevGroupingPolicyError('idempotency_conflict','This grouping change ID was already used for different distances');
        const result=RockdevGroupingPolicyApplyResponseV1Schema.parse(receipt.response);await client.query('COMMIT');return result;
      }
      const policy=await readGroupingPolicy(client);
      if(policy.revision!==request.expectedRevision)throw new RockdevGroupingPolicyError('revision_conflict','Grouping distances changed; reload before applying');
      const before=await state(client);
      if(sha(before)!==request.stateSha256)throw new RockdevGroupingPolicyError('preview_stale','Places or access options changed since this preview; preview the distances again');
      if(canonicalJson(policy.distances)!==canonicalJson(request.distances))await reconcilePlaceGroups(client,actor,request.mutationId,request.distances);
      const after=await state(client);
      const result=RockdevGroupingPolicyApplyResponseV1Schema.parse({schemaVersion:1,mutationId:request.mutationId,
        policy:{schemaVersion:1,revision:policy.revision+1,distances:request.distances,updatedAt:new Date().toISOString(),updatedBy:actor},
        changes:changes(before.places,after.places)});
      await client.query(`INSERT INTO rockdev.geographic_grouping_policy_revisions
        (revision,sector_metres,area_metres,region_metres,updated_at,actor_user_id,mutation_id,request_sha256,response)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9::jsonb)`,[result.policy.revision,request.distances.sectorMetres,
          request.distances.areaMetres,request.distances.regionMetres,result.policy.updatedAt,actor,request.mutationId,requestSha,JSON.stringify(result)]);
      await client.query('COMMIT');return result;
    }catch(error){await client.query('ROLLBACK');throw error;}finally{client.release();}
  }
}

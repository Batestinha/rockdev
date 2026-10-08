import {createHash} from 'node:crypto';
import {canonicalJson,UuidSchema,RockdevRetainedPlacePromotionSnapshotSchema,
  RockdevCatalogBindingsRequestSchema,RockdevCatalogBindingsResponseSchema,
  type RockdevCatalogBindingsRequest,type RockdevCatalogBindingsResponse,
  type RockdevCurrentPlacePromotionSnapshot} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {AccessService} from '../access-service.js';
import {RockdevPromotionError} from './promotion-service.js';
import {RockdevCatalogProposalConflictError,RockdevCatalogProposalUnavailableError,
  type RockdevCatalogProposalSubmitter,type RockdbRequestCredential} from './catalog-proposal-boundary.js';

const digest=(value:unknown)=>createHash('sha256').update(canonicalJson(value)).digest('hex');
type Binding=RockdevCatalogBindingsResponse['bindings'][number];
function resource(change:RockdevCurrentPlacePromotionSnapshot['envelope']['changes'][number]):Omit<Binding,'catalogEntityId'|'catalogVersion'>|undefined {
  const id=(prefix:string,suffix='')=>{
    if(!change.localRef.startsWith(prefix)||!change.localRef.endsWith(suffix))throw new Error('Sealed resource reference is invalid');
    return UuidSchema.parse(change.localRef.slice(prefix.length,suffix?-suffix.length:undefined));
  };
  if(change.entityKind==='PLACE')return {resourceKind:change.placeKind==='BOULDER'?'BOULDER':'CONTAINER_PLACE',resourceId:id('place:')};
  if(change.entityKind==='PROBLEM')return {resourceKind:'TOPO_LINE',resourceId:id('line:',':problem')};
  if(change.entityKind!=='ACCESS_FEATURE')return undefined;
  if(change.featureKind==='PARKING')return {resourceKind:'PARKING',resourceId:id('access:parking:')};
  if(change.featureKind==='SECTOR_MARKER')return {resourceKind:'SECTOR_ACCESS_POINT',resourceId:id('access:sector-marker:')};
  if('approachId' in change)return {resourceKind:'APPROACH',resourceId:change.approachId};
  return {resourceKind:'APPROACH_ROUTE',resourceId:id('access:approach:')};
}

export class RockdevCatalogBindingService {
  constructor(private readonly pool:DatabasePool,private readonly access:AccessService,
    private readonly boundary:RockdevCatalogProposalSubmitter) {}

  async reconcile(actorInput:string,snapshotInput:string,requestInput:RockdevCatalogBindingsRequest,credential:RockdbRequestCredential) {
    const actor=UuidSchema.parse(actorInput),snapshotId=UuidSchema.parse(snapshotInput),request=RockdevCatalogBindingsRequestSchema.parse(requestInput);
    const allowed=await this.access.check({userId:actor,applicationKey:'rockdev',permissionKey:'rockdev.curate'});
    if(!allowed.allowed)throw new RockdevPromotionError('permission_denied','RockDB identity refresh requires current curator access');
    const client=await this.pool.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL SERIALIZABLE');await client.query('SET LOCAL statement_timeout=8000');
      await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))',[`rockdev-catalog-identities:${snapshotId}`]);
      const row=(await client.query(`SELECT s.canonical_payload,s.snapshot_sha256,s.actor_user_id,r.proposal_id
        FROM rockdev.place_promotion_snapshots_v2 s JOIN rockdev.place_catalog_submissions_v2 r ON r.snapshot_id=s.id
        WHERE s.id=$1 AND s.actor_user_id=$2`,[snapshotId,actor])).rows[0];
      if(!row||digest(row.canonical_payload)!==row.snapshot_sha256)
        throw new RockdevPromotionError('snapshot_not_found','A submitted snapshot from this curator is required');
      if(row.snapshot_sha256!==request.expectedSnapshotSha256)
        throw new RockdevPromotionError('snapshot_review_mismatch','Refresh must identify the original sealed snapshot');
      const snapshot=RockdevRetainedPlacePromotionSnapshotSchema.parse({...row.canonical_payload,snapshotSha256:row.snapshot_sha256});
      if(snapshot.schemaVersion!==4&&snapshot.schemaVersion!==5&&snapshot.schemaVersion!==6)
        throw new RockdevPromotionError('snapshot_not_ready','This historical snapshot remains retained; use a current RockDB publication');
      const requestSha256=digest({snapshotId,request});
      const existing=(await client.query(`SELECT snapshot_id,mutation_id,request_sha256,response FROM rockdev.catalog_publication_imports
        WHERE snapshot_id=$1 OR mutation_id=$2 LIMIT 2`,[snapshotId,request.mutationId])).rows;
      if(existing.some(r=>r.snapshot_id!==snapshotId||r.mutation_id===request.mutationId&&r.request_sha256!==requestSha256))
        throw new RockdevPromotionError('idempotency_conflict','RockDB refresh mutation already identifies another snapshot');
      const replay=existing.find(r=>r.snapshot_id===snapshotId);
      if(replay){await client.query('COMMIT');return RockdevCatalogBindingsResponseSchema.parse({...replay.response,replayed:true});}
      let receipt;
      try {receipt=await this.boundary.loadPublicationReceipt(row.proposal_id,credential,snapshot.schemaVersion===6?6:5);}
      catch(error){
        if(error instanceof RockdevCatalogProposalConflictError)throw new RockdevPromotionError('snapshot_not_ready',error.message);
        if(error instanceof RockdevCatalogProposalUnavailableError)throw new RockdevPromotionError('rockdb_unavailable',error.message);
        throw error;
      }
      const envelope=snapshot.envelope;
      if(receipt.submittedByUserId!==actor||receipt.payloadSha256!==digest(envelope)||receipt.sourceRecordId!==envelope.sourceRecordId||
        receipt.sourceVersion!==envelope.sourceVersion||receipt.result.proposalId!==row.proposal_id||digest(receipt.result)!==receipt.resultSha256||
        receipt.result.entities.length!==envelope.changes.length||
        receipt.result.entities.some(e=>!envelope.changes.some(c=>c.localRef===e.localRef)))
        throw new RockdevPromotionError('snapshot_integrity_failed','RockDB receipt does not match all original sealed changes');
      const bindings:Binding[]=[],sources=new Map<string,string>();
      for(const change of envelope.changes){
        let target=resource(change);const entity=receipt.result.entities.find(e=>e.localRef===change.localRef)!;
        if(change.targetCatalogEntityId&&entity.entityId!==change.targetCatalogEntityId)
          throw new RockdevPromotionError('snapshot_integrity_failed','Accepted RockDB identity differs from its sealed target');
        if(!target)continue;
        if(target.resourceKind==='APPROACH'){
          const legacy=(await client.query(`SELECT b.catalog_entity_id,
            EXISTS(SELECT 1 FROM rockdev.legacy_approach_migrations m WHERE m.approach_id=b.resource_id AND m.disposition='CONVERTED')
              OR EXISTS(SELECT 1 FROM rockdev.legacy_approach_reassignments r WHERE r.approach_id=b.resource_id) retained
            FROM rockdev.catalog_entity_bindings_v3 b WHERE b.resource_kind='APPROACH_ROUTE' AND b.resource_id=$1 FOR SHARE OF b`,[target.resourceId])).rows[0];
          if(legacy){
            if(!legacy.retained||legacy.catalog_entity_id!==entity.entityId)
              throw new RockdevPromotionError('idempotency_conflict','A converted approach must retain its accepted historical RockDB identity');
            // The original globally unique binding remains authoritative. Its
            // namespace is retained for older readers and receipts.
            target={...target,resourceKind:'APPROACH_ROUTE'};
          }
        }
        bindings.push({...target,catalogEntityId:entity.entityId,catalogVersion:entity.version});sources.set(`${target.resourceKind}:${target.resourceId}`,change.localRef);
      }
      if(new Set(bindings.map(b=>b.catalogEntityId)).size!==bindings.length)
        throw new RockdevPromotionError('snapshot_integrity_failed','A RockDB entity cannot bind different Rockdev resources');
      bindings.sort((a,b)=>`${a.resourceKind}:${a.resourceId}`.localeCompare(`${b.resourceKind}:${b.resourceId}`));
      const importedAt=new Date().toISOString(),receiptSha256=digest(receipt);
      const response=RockdevCatalogBindingsResponseSchema.parse({snapshotId,snapshotSha256:row.snapshot_sha256,catalogProposalId:row.proposal_id,
        receiptSha256,importedAt,replayed:false,bindings});
      await client.query(`INSERT INTO rockdev.catalog_publication_imports(snapshot_id,mutation_id,actor_user_id,request_sha256,
        receipt,receipt_sha256,response,imported_at) VALUES($1,$2,$3,$4,$5::jsonb,$6,$7::jsonb,$8)`,
        [snapshotId,request.mutationId,actor,requestSha256,canonicalJson(receipt),receiptSha256,canonicalJson(response),importedAt]);
      for(const b of bindings){
        await client.query('SELECT pg_advisory_xact_lock(hashtextextended($1::text,0))',[`rockdev-catalog-binding:${b.resourceKind}:${b.resourceId}`]);
        const current=(await client.query(`SELECT catalog_entity_id,catalog_version::text FROM rockdev.catalog_entity_bindings_v3
          WHERE resource_kind=$1 AND resource_id=$2 FOR UPDATE`,[b.resourceKind,b.resourceId])).rows[0];
        if(b.resourceKind==='APPROACH'){
          const legacy=(await client.query(`SELECT catalog_entity_id FROM rockdev.catalog_entity_bindings_v3
            WHERE resource_kind='APPROACH_ROUTE' AND resource_id=$1 FOR SHARE`,[b.resourceId])).rows[0];
          if(legacy&&legacy.catalog_entity_id!==b.catalogEntityId)
            throw new RockdevPromotionError('idempotency_conflict','A converted approach must retain its accepted historical RockDB identity');
        }
        if(current&&current.catalog_entity_id!==b.catalogEntityId)
          throw new RockdevPromotionError('idempotency_conflict','A resource already has a different accepted RockDB identity; resolve it in RockDB review');
        await client.query(`INSERT INTO rockdev.catalog_entity_binding_history(resource_kind,resource_id,catalog_entity_id,catalog_version,
          proposal_id,proposal_payload_sha256,recorded_at,snapshot_id,local_ref)
          VALUES($1,$2,$3,$4,$5,$6,$7,$8,$9)`,[b.resourceKind,b.resourceId,b.catalogEntityId,b.catalogVersion,row.proposal_id,
          receipt.payloadSha256,importedAt,snapshotId,sources.get(`${b.resourceKind}:${b.resourceId}`)]);
        if(!current)await client.query(`INSERT INTO rockdev.catalog_entity_bindings_v3(resource_kind,resource_id,catalog_entity_id,
          catalog_version,proposal_id,proposal_payload_sha256,recorded_at) VALUES($1,$2,$3,$4,$5,$6,$7)`,
          [b.resourceKind,b.resourceId,b.catalogEntityId,b.catalogVersion,row.proposal_id,receipt.payloadSha256,importedAt]);
        else if(Number(current.catalog_version)<b.catalogVersion)await client.query(`UPDATE rockdev.catalog_entity_bindings_v3
          SET catalog_version=$3,proposal_id=$4,proposal_payload_sha256=$5,recorded_at=$6 WHERE resource_kind=$1 AND resource_id=$2`,
          [b.resourceKind,b.resourceId,b.catalogVersion,row.proposal_id,receipt.payloadSha256,importedAt]);
      }
      await client.query(`INSERT INTO rockdev.audit_events(actor_user_id,action,target_type,target_id,detail)
        VALUES($1,'rockdev.catalog.identities.imported','place_promotion_snapshot',$2,$3::jsonb)`,
        [actor,snapshotId,canonicalJson({catalogProposalId:row.proposal_id,receiptSha256,bindingCount:bindings.length})]);
      await client.query('COMMIT');return response;
    }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}
    finally{client.release();}
  }
}

import {createHash} from 'node:crypto';
import * as C from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {AccessService} from '../access-service.js';
import {RockdevSharedApproachError,RockdevSharedApproachService} from './shared-approach-service.js';
import {ApproachSnapError} from '@topomare/rockdev-contracts';
type Operation=C.RockdevOfflineApproachOperation;
type Receipt=C.RockdevOfflineOperationReceiptV10;

/** Reconstruct the exact normal mutation binding before recovering a lost acknowledgement. */
function binding(op:Operation){
  const request=C.rockdevOfflineApproachRequest(op);
  const target=op.kind==='APPROACH_PREFERENCES'?{resourceKind:'PREFERENCES',resourceId:op.sectorId}:
    op.kind==='APPROACH_SEGMENT'?{resourceKind:'SEGMENT',resourceId:op.segmentId}:
    op.kind==='APPROACH_PATH'?{resourceKind:'PATH',resourceId:op.pathId}:
    op.kind==='APPROACH_OWNERS'?{resourceKind:'OWNERS',resourceId:op.approachId}:
    op.kind==='APPROACH_PARKING_CREATE'||op.kind==='APPROACH_PARKING_UPDATE'?{resourceKind:'PARKING',resourceId:op.parkingId}:
    op.kind==='APPROACH_ENTRY_CREATE'||op.kind==='APPROACH_ENTRY_UPDATE'?{resourceKind:'ENTRY_POINT',resourceId:op.entryPointId}:
    op.kind==='APPROACH_ENDPOINT_RETIRE'?{resourceKind:op.endpointKind,resourceId:op.endpointId}:
    {resourceKind:'APPROACH',resourceId:op.approachId};
  return {...target,request:{...request,
    ...(op.kind==='APPROACH_SEGMENT'||op.kind==='APPROACH_PATH'?{approachId:op.approachId}:{}),
    ...(op.kind==='APPROACH_RETIRE'||op.kind==='APPROACH_ENDPOINT_RETIRE'?{action:'RETIRE'}:{}),
  }};
}
export class RockdevOfflineApproachSyncV10{
  constructor(private readonly access:AccessService,private readonly shared:RockdevSharedApproachService){}
  async recover(client:PoolClient,actor:string,op:Operation):Promise<Receipt|undefined>{
    const row=(await client.query<{request_sha256:string;response_payload:unknown}>(`
      SELECT request_sha256,response_payload FROM rockdev.shared_approach_mutations WHERE actor_user_id=$1 AND mutation_id=$2`,
      [actor,op.operationId])).rows[0];
    if(!row)return undefined;
    const sha=createHash('sha256').update(C.canonicalJson(binding(op))).digest('hex');
    if(row.request_sha256!==sha)throw new RockdevSharedApproachError('idempotency_conflict','Original approach operation identity was reused');
    const response=C.ApproachMutationResponseSchema.parse(row.response_payload);
    return {operationId:op.operationId,status:'APPLIED',recordId:response.resourceId,approachMutation:response};
  }
  async apply(actor:string,op:Operation):Promise<Receipt>{
    if(!(await this.access.check({userId:actor,applicationKey:'rockdev',permissionKey:'rockdev.curate'},{fresh:true})).allowed)
      return {operationId:op.operationId,status:'REVOKED',reason:'grant_revoked',draftValue:op};
    const raw=C.rockdevOfflineApproachRequest(op);
    try{
      const response=op.kind==='APPROACH_CREATE'?await this.shared.create(actor,C.ApproachCreateRequestSchema.parse(raw)):
        op.kind==='APPROACH_IDENTITY'?await this.shared.identity(actor,op.approachId,C.ApproachIdentityPatchSchema.parse(raw)):
        op.kind==='APPROACH_SEGMENT'?await this.shared.segment(actor,op.approachId,op.segmentId,C.ApproachSegmentPatchSchema.parse(raw)):
        op.kind==='APPROACH_PATH'?await this.shared.path(actor,op.approachId,op.pathId,C.ApproachPathPatchSchema.parse(raw)):
        op.kind==='APPROACH_OWNERS'?await this.shared.owners(actor,op.approachId,C.ApproachMembershipPatchSchema.parse(raw)):
        op.kind==='APPROACH_RETIRE'?await this.shared.retire(actor,op.approachId,C.ApproachRetireSchema.parse(raw)):
        op.kind==='APPROACH_PREFERENCES'?await this.shared.preferences(actor,op.sectorId,C.SectorApproachPreferencesSchema.parse(raw)):
        op.kind==='APPROACH_PARKING_CREATE'?await this.shared.createParking(actor,C.RockdevParkingCreateRequestV2Schema.parse(raw)):
        op.kind==='APPROACH_PARKING_UPDATE'?await this.shared.updateParking(actor,op.parkingId,C.RockdevParkingUpdateRequestV2Schema.parse(raw)):
        op.kind==='APPROACH_ENTRY_CREATE'?await this.shared.createEntry(actor,C.RockdevEntryCreateRequestV2Schema.parse(raw)):
        op.kind==='APPROACH_ENTRY_UPDATE'?await this.shared.updateEntry(actor,op.entryPointId,C.RockdevEntryUpdateRequestV2Schema.parse(raw)):
        await this.shared.retireEndpoint(actor,op.endpointId,op.endpointKind,C.RockdevAccessRetireRequestV2Schema.parse(raw));
      return {operationId:op.operationId,status:'APPLIED',recordId:response.resourceId,approachMutation:response};
    }catch(error){
      if(error instanceof RockdevSharedApproachError)return {operationId:op.operationId,
        status:error.code==='resource_unavailable'?'DEFERRED':error.code==='revision_conflict'||error.code==='missing_owner_context'?'STALE':'REJECTED',
        reason:error.code,draftValue:op};
      if(error instanceof ApproachSnapError)return {operationId:op.operationId,status:'REJECTED',reason:error.code.toLowerCase(),draftValue:op};
      throw error;
    }
  }
}

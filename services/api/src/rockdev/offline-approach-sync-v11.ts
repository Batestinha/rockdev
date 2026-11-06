import {createHash} from 'node:crypto';
import * as C from '@topomare/rockdev-contracts';
import type {PoolClient} from 'pg';
import type {AccessService} from '../access-service.js';
import {RockdevSharedApproachError} from './shared-approach-model.js';
import {RockdevSharedApproachServiceV3} from './shared-approach-service-v3.js';
import {ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';

type Operation=C.RockdevOfflineApproachOperationV11;
type Receipt=C.RockdevOfflineOperationReceiptV11;
function binding(operation:Operation){const request=C.rockdevOfflineApproachRequestV11(operation),target=C.rockdevOfflineApproachTargetV11(operation);
  return {...target,request:{...request,...operation.kind==='APPROACH_SEGMENT'||operation.kind==='APPROACH_PATH'?{approachId:operation.approachId}:{},
    ...operation.kind==='APPROACH_RETIRE'||operation.kind==='APPROACH_PARKING_RETIRE'?{action:'RETIRE'}:{}}};}
export class RockdevOfflineApproachSyncV11{
  constructor(private readonly access:AccessService,private readonly shared:RockdevSharedApproachServiceV3){}
  async recover(client:PoolClient,actor:string,operation:Operation):Promise<Receipt|undefined>{
    const row=(await client.query<{request_sha256:string;response_payload:unknown}>(`SELECT request_sha256,response_payload
      FROM rockdev.shared_approach_mutations WHERE actor_user_id=$1 AND mutation_id=$2`,[actor,operation.operationId])).rows[0];
    if(!row)return undefined;
    if(row.request_sha256!==createHash('sha256').update(C.canonicalJson(binding(operation))).digest('hex'))
      throw new RockdevSharedApproachError('idempotency_conflict','Original approach operation identity was reused');
    const response=C.ApproachMutationResponseV3Schema.parse(row.response_payload);
    return {operationId:operation.operationId,status:'APPLIED',recordId:response.resourceId,approachMutation:response};
  }
  async apply(actor:string,operation:Operation):Promise<Receipt>{
    if(!(await this.access.check({userId:actor,applicationKey:'rockdev',permissionKey:'rockdev.curate'},{fresh:true})).allowed)
      return {operationId:operation.operationId,status:'REVOKED',reason:'grant_revoked',draftValue:operation};
    const raw=C.rockdevOfflineApproachRequestV11(operation);
    try{
      const response=operation.kind==='APPROACH_CREATE'?await this.shared.create(actor,C.ApproachCreateRequestV3Schema.parse(raw)):
        operation.kind==='APPROACH_IDENTITY'?await this.shared.identity(actor,operation.approachId,C.ApproachIdentityPatchV3Schema.parse(raw)):
        operation.kind==='APPROACH_SEGMENT'?await this.shared.segment(actor,operation.approachId,operation.segmentId,C.ApproachSegmentPatchV3Schema.parse(raw)):
        operation.kind==='APPROACH_PATH'?await this.shared.path(actor,operation.approachId,operation.pathId,C.ApproachPathPatchV3Schema.parse(raw)):
        operation.kind==='APPROACH_OWNERS'?await this.shared.owners(actor,operation.approachId,C.ApproachMembershipPatchV3Schema.parse(raw)):
        operation.kind==='APPROACH_RETIRE'?await this.shared.retire(actor,operation.approachId,C.ApproachRetireV3Schema.parse(raw)):
        operation.kind==='APPROACH_PREFERENCES'?await this.shared.preferences(actor,operation.sectorId,C.SectorApproachPreferencesV3Schema.parse(raw)):
        operation.kind==='APPROACH_PARKING_CREATE'?await this.shared.createParking(actor,C.RockdevParkingCreateRequestV3Schema.parse(raw)):
        operation.kind==='APPROACH_PARKING_UPDATE'?await this.shared.updateParking(actor,operation.parkingId,C.RockdevParkingUpdateRequestV3Schema.parse(raw)):
        await this.shared.retireParking(actor,operation.parkingId,C.RockdevParkingRetireRequestV3Schema.parse(raw));
      return {operationId:operation.operationId,status:'APPLIED',recordId:response.resourceId,approachMutation:response};
    }catch(error){if(error instanceof ClimbingTransportError)return {operationId:operation.operationId,
      status:[401,403].includes(error.status)?'REVOKED':error.status===409?'STALE':error.status>=500?'DEFERRED':'REJECTED',
      reason:error.code,draftValue:operation};
      if(error instanceof RockdevSharedApproachError)return {operationId:operation.operationId,
      status:error.code==='resource_unavailable'||error.code==='upgrade_required'?'DEFERRED':
        error.code==='revision_conflict'||error.code==='missing_owner_context'?'STALE':'REJECTED',reason:error.code,draftValue:operation};
      if(error instanceof C.ApproachSnapError)return {operationId:operation.operationId,status:'REJECTED',reason:error.code.toLowerCase(),draftValue:operation};
      throw error;}
  }
}

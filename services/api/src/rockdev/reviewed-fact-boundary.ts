import {ApprovedDeliveryReceiptV2Schema,RockdevDeliveryAuthorizationV1Schema,ReviewedFactsDeliveryV1Schema,
  RockdbApiBaseUrlSchema,RockdbServiceOriginSchema,type RockdevReviewedFactsV1} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
export type FactAuthorization=z.infer<typeof RockdevDeliveryAuthorizationV1Schema>;
export type FactReceipt=z.infer<typeof ApprovedDeliveryReceiptV2Schema>;
export interface ReviewedFactBoundary {
  verify(authorization:FactAuthorization):Promise<void>;
  deliver(authorizationId:string,payload:RockdevReviewedFactsV1):Promise<FactReceipt>;
}
export async function boundedFactJson(response:Response,max=2_097_152):Promise<unknown>{
  if(!response.ok){await response.body?.cancel();throw new Error(`reviewed_facts_http_${response.status}`);}
  const reader=response.body?.getReader();if(!reader)throw new Error('reviewed_facts_empty_response');
  const chunks:Uint8Array[]=[];let bytes=0;
  try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.byteLength;
    if(bytes>max)throw new Error('reviewed_facts_response_too_large');chunks.push(part.value);}
    return JSON.parse(Buffer.concat(chunks,bytes).toString('utf8'));
  }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
}
export class HttpReviewedFactBoundary implements ReviewedFactBoundary {
  private readonly catalog:string;private readonly platform:string;
  constructor(catalog:string,platform:string,private readonly token:string,private readonly serviceToken:()=>Promise<string>,private readonly timeoutMs=10000){
    this.catalog=RockdbApiBaseUrlSchema.parse(catalog);this.platform=RockdbServiceOriginSchema.parse(platform);
  }
  async verify(authorization:FactAuthorization){
    const claim=RockdevDeliveryAuthorizationV1Schema.parse(authorization);
    const response=await fetch(`${this.platform}/internal/v1/rockdev-reviewed-delivery-approval`,{method:'POST',redirect:'error',
      headers:{authorization:`Bearer ${await this.serviceToken()}`,'content-type':'application/json'},signal:AbortSignal.timeout(this.timeoutMs),
      body:JSON.stringify({schemaVersion:1,contract:'platform.approved-delivery.verify.v1',authorizationId:claim.id,
        payloadSha256:claim.payloadSha256,idempotencyKey:claim.idempotencyKey,approvingUserId:claim.approvingUserId,destination:'rockdb'})});
    const proof=RockdevDeliveryAuthorizationV1Schema.parse(await boundedFactJson(response,8192));
    if(proof.id!==claim.id||proof.payloadSha256!==claim.payloadSha256||proof.idempotencyKey!==claim.idempotencyKey||
      proof.approvingUserId!==claim.approvingUserId)throw new Error('reviewed_facts_authorization_mismatch');
  }
  async deliver(authorizationId:string,payload:RockdevReviewedFactsV1){
    const body=ReviewedFactsDeliveryV1Schema.parse({schemaVersion:1,contract:'catalog.reviewed-delivery.v1',authorizationId,payload});
    return ApprovedDeliveryReceiptV2Schema.parse(await boundedFactJson(await fetch(`${this.catalog}/v1/catalog/reviewed-deliveries`,{
      method:'POST',redirect:'error',headers:{authorization:`Bearer ${this.token}`,'content-type':'application/json'},
      body:JSON.stringify(body),signal:AbortSignal.timeout(this.timeoutMs)}),131072));
  }
}

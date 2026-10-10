import {randomUUID} from 'node:crypto';
import {RockdbServiceOriginSchema,ROCKDEV_PROVIDER_INTERNAL_PATH,ProviderAccountListSchema,
  ProviderCredentialGrantSchema,ProviderCredentialLeaseSchema,
  type ProviderKey,type ProviderCredentialGrantRequest,type ProviderAccountList,type ProviderCredentialLease,
  type ProviderValidationSchema} from '@topomare/rockdev-contracts';
import type {z} from 'zod';

export interface PlatformProviderAccounts {
  list(provider:ProviderKey):Promise<ProviderAccountList>;
  lease(input:Omit<ProviderCredentialGrantRequest,'schemaVersion'|'requestId'|'requestedTtlSeconds'>):Promise<ProviderCredentialLease>;
  observe(provider:ProviderKey,accountId:string,validation:z.infer<typeof ProviderValidationSchema>):Promise<void>;
}
export class ProviderBoundaryError extends Error {
  constructor(){super('Provider account service unavailable');}
}
export class HttpPlatformProviderAccounts implements PlatformProviderAccounts {
  private readonly origin:string;
  constructor(origin:string,private readonly token:()=>Promise<string>,private readonly timeoutMs=5000,
    private readonly fetcher:typeof fetch=fetch){this.origin=RockdbServiceOriginSchema.parse(origin);}
  private async post(provider:ProviderKey,operation:string,body:unknown):Promise<unknown>{
    try{
      const response=await this.fetcher(`${this.origin}/platform-api${ROCKDEV_PROVIDER_INTERNAL_PATH}/${provider}/${operation}`,{
        method:'POST',redirect:'error',signal:AbortSignal.timeout(this.timeoutMs),
        headers:{authorization:`Bearer ${await this.token()}`,'content-type':'application/json',accept:'application/json'},
        body:JSON.stringify(body),
      });
      if(!response.ok){await response.body?.cancel();throw new ProviderBoundaryError();}
      if(response.status===204)return;
      if(!response.body)throw new ProviderBoundaryError();
      const reader=response.body.getReader(),parts:Uint8Array[]=[];let length=0;
      try{for(;;){const part=await reader.read();if(part.done)break;
        length+=part.value.length;if(length>65536)throw new ProviderBoundaryError();parts.push(part.value);}
      }finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
      return JSON.parse(Buffer.concat(parts,length).toString('utf8'));
    }catch{throw new ProviderBoundaryError();}
  }
  async list(provider:ProviderKey){
    const result=ProviderAccountListSchema.parse(await this.post(provider,'metadata',{}));
    if(result.provider!==provider)throw new ProviderBoundaryError();return result;
  }
  async lease(input:Omit<ProviderCredentialGrantRequest,'schemaVersion'|'requestId'|'requestedTtlSeconds'>){
    const requestId=randomUUID();
    const grant=ProviderCredentialGrantSchema.parse(await this.post(input.provider,'grants',{
      ...input,schemaVersion:2,requestId,requestedTtlSeconds:120,
    }));
    if(grant.requestId!==requestId||input.accountId&&grant.accountId!==input.accountId||
      input.expectedCredentialVersion!==undefined&&grant.credentialVersion!==input.expectedCredentialVersion)
      throw new ProviderBoundaryError();
    const leaseRequestId=randomUUID();
    const lease=ProviderCredentialLeaseSchema.parse(await this.post(input.provider,'leases',{
      schemaVersion:2,requestId:leaseRequestId,grantId:grant.grantId,accountId:grant.accountId,
      credentialVersion:grant.credentialVersion,workerSubject:({'google-maps':'rockdev.google.renderer',
        'cesium-ion':'rockdev.cesium.renderer','dgt-cdd':'rockdev.dgt.worker'} as const)[input.provider],
      ...(input.acquisitionJobId?{acquisitionJobId:input.acquisitionJobId}:{}),
    }));
    if(lease.requestId!==leaseRequestId||lease.accountId!==grant.accountId||lease.credentialVersion!==grant.credentialVersion||
      lease.selectionRevision!==grant.selectionRevision||lease.credential.provider!==input.provider)
      throw new ProviderBoundaryError();
    return lease;
  }
  async observe(provider:ProviderKey,accountId:string,validation:z.infer<typeof ProviderValidationSchema>){
    await this.post(provider,'validations',{accountId,validation});
  }
}

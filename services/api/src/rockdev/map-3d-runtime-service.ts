import {z} from 'zod';
import {Map3DStartRequestSchema,Map3DTestRequestSchema,Map3DStartResponseSchema,Map3DConfigurationRequestSchema,orderedProviderAccounts,type Map3DConfiguration,
  type Map3DProvider} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {PlatformProviderAccounts} from '../platform-provider-accounts.js';
import type {RockdevActor} from '../platform-rockdev-authorization-provider.js';
import {Map3DBudgetService,Map3DBudgetError} from './map-3d-budget-service.js';
import {CesiumIonError,resolveCesiumIonEndpoint} from './cesium-ion-broker.js';

/** Only the root is fetched by Rockdev; child streaming stays direct. The root
 * is never stored on disk/in SQL or retried by fetch. Each new root dispatch
 * has a committed, one-use, global provider reservation BEFORE network I/O. */
export async function fetchAdmittedRoot(url:string,fetcher:typeof fetch=fetch){
  try{
    const response=await fetcher(url,{redirect:'error',signal:AbortSignal.timeout(15000),headers:{accept:'application/json','cache-control':'no-store'}});
    if(!response.ok){await response.body?.cancel();throw new CesiumIonError(response.status===429?'QUOTA_EXCEEDED':
      response.status===401||response.status===403?'INVALID':'NETWORK_ERROR');}
    const reader=response.body?.getReader();if(!reader)throw new CesiumIonError('PROVIDER_DRIFT');
    let bytes=0;const parts:Uint8Array[]=[];
    try{for(;;){const part=await reader.read();if(part.done)break;bytes+=part.value.length;
      if(bytes>4*1024*1024)throw new CesiumIonError('PROVIDER_DRIFT');parts.push(part.value);}}
    finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
    return JSON.parse(Buffer.concat(parts,bytes).toString('utf8')) as unknown;
  }catch(error){throw error instanceof CesiumIonError?error:new CesiumIonError('NETWORK_ERROR');}
}

export class Map3DRuntimeService {
  readonly budgets:Map3DBudgetService;
  constructor(private readonly pool:DatabasePool,private readonly providers:PlatformProviderAccounts,
    private readonly cesiumEnabled:boolean,private readonly fetcher:typeof fetch=fetch){this.budgets=new Map3DBudgetService(pool);}
  async configuration(actor:RockdevActor,raw:unknown={}):Promise<Map3DConfiguration>{
    const input=Map3DConfigurationRequestSchema.parse(raw);
    const development='developmentSessionId' in input?await this.budgets.developmentStatus(actor,input):undefined;
    const providers=await Promise.all((['cesium-ion','google-maps'] as const).map(async provider=>{
      const accounts=await this.providers.list(provider);
      return {provider,available:(provider!=='cesium-ion'||this.cesiumEnabled)&&orderedProviderAccounts(accounts).length>0,
        selectionRevision:accounts.selectionRevision,
        accounts:accounts.accounts.map(({accountId,credentialVersion,enabled})=>({accountId,credentialVersion,enabled})),
        budget:await this.budgets.status(provider)};
    }));
    return {schemaVersion:2,providers,...(development?{development}:{})};
  }
  async start(actor:RockdevActor,raw:unknown,validationOnly=false){
    const testInput=validationOnly?Map3DTestRequestSchema.parse(raw):undefined;
    const input=testInput??Map3DStartRequestSchema.parse(raw);
    if(input.provider==='cesium-ion'&&!this.cesiumEnabled)throw new Map3DBudgetError('provider_disabled',503);
    const accounts=await this.providers.list(input.provider);
    if(accounts.selectionRevision!==input.selectionRevision)throw new Map3DBudgetError('configuration_changed');
    const chosen=testInput?accounts.accounts.find(account=>account.accountId===testInput.accountId&&account.credentialVersion===testInput.credentialVersion):orderedProviderAccounts(accounts)[0];
    if(!chosen)throw new Map3DBudgetError('no_available_account');
    const {requestId,provider,sessionId,selectionRevision,developmentSessionId}=input;
    await this.budgets.reserve(actor,{requestId,provider,sessionId,selectionRevision,...(developmentSessionId?{developmentSessionId}:{})},
      `${chosen.accountId}:${chosen.credentialVersion}:${validationOnly}`);
    await this.pool.query(`INSERT INTO rockdev.map_3d_runtime_bindings(request_id,account_id,credential_version,selection_revision)
      VALUES($1,$2,$3,$4) ON CONFLICT(request_id) DO NOTHING`,[input.requestId,chosen.accountId,chosen.credentialVersion,input.selectionRevision]);
    await this.budgets.dispatchOnce(actor.topomareUserId,input.requestId);
    try{
      const lease=await this.providers.lease({provider:input.provider,purpose:validationOnly?'VALIDATE':input.provider==='cesium-ion'?'CESIUM_VIEW':'GOOGLE_VIEW',
        accountId:chosen.accountId,expectedCredentialVersion:chosen.credentialVersion,excludedAccountIds:[]});
      if(lease.selectionRevision!==input.selectionRevision||lease.credential.provider!==input.provider)
        throw new Map3DBudgetError('configuration_changed');
      const common={schemaVersion:2,requestId:input.requestId,accountId:chosen.accountId,credentialVersion:chosen.credentialVersion,label:chosen.label};
      if(lease.credential.provider==='google-maps')return Map3DStartResponseSchema.parse({...common,provider:'google-maps',apiKey:lease.credential.apiKey});
      if(lease.credential.provider!=='cesium-ion')throw new Map3DBudgetError('provider_mismatch');
      const endpoint=await resolveCesiumIonEndpoint(lease.credential.accessToken,this.fetcher);
      const root=await fetchAdmittedRoot(endpoint.url,this.fetcher);
      return Map3DStartResponseSchema.parse({...common,provider:'cesium-ion',endpoint,root});
    }catch(error){
      const result=error instanceof CesiumIonError?error.result:'UNKNOWN_ERROR';
      await this.pool.query('UPDATE rockdev.map_3d_runtime_bindings SET result=$2 WHERE request_id=$1 AND result IS NULL',[input.requestId,result]);
      // No automatic account rotation, including for quota or network failure.
      throw new Map3DBudgetError('provider_'+result.toLowerCase(),503);
    }
  }
  async observe(actorId:string,raw:unknown){
    const input=z.object({requestId:z.string().uuid(),result:z.enum(['VALID','NETWORK_ERROR','QUOTA_EXCEEDED','BROWSER_UNSUPPORTED','UNKNOWN_ERROR'])}).strict().parse(raw);
    const {rows:[binding]}=await this.pool.query<{provider:Map3DProvider;account_id:string;credential_version:string}>(`
      UPDATE rockdev.map_3d_runtime_bindings b SET result=$3 FROM rockdev.map_3d_admissions a
      WHERE a.request_id=b.request_id AND a.request_id=$1 AND a.actor_id=$2
        AND (b.result IS NULL OR b.result=$3) RETURNING a.provider,b.account_id,b.credential_version`,[input.requestId,actorId,input.result]);
    if(!binding)throw new Map3DBudgetError('observation_conflict');
    await this.providers.observe(binding.provider,binding.account_id,{credentialVersion:Number(binding.credential_version),
      result:input.result,checkedAt:new Date().toISOString(),source:'BROWSER'});
  }
}

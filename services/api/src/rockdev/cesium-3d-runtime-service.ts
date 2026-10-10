import {createHash} from 'node:crypto';
import {canonicalJson,orderedProviderAccounts,Cesium3DAttemptSchema,Cesium3DStartRequestSchema,
  Cesium3DTestRequestSchema,Cesium3DObservationSchema,type Google3DLoadAllowance,
  type Cesium3DStartRequest,type Cesium3DTestRequest} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {PlatformProviderAccounts} from '../platform-provider-accounts.js';
import {resolveCesiumIonEndpoint,CesiumIonError} from './cesium-ion-broker.js';
import {Cesium3DFailureSchema,type Cesium3DEndpoint,type Cesium3DFailure} from '@topomare/rockdev-contracts';
import {Google3DLoadService} from './google-3d-load-service.js';

type Attempt={attempt_id:string;actor_id:string;session_id:string;request_fingerprint:string;
  selection_revision:string;account_id:string;credential_version:string;validation_only:boolean;
  result:string|null;expires_at:Date};
export class CesiumRuntimeError extends Error {
  constructor(readonly code:'configuration_changed'|'no_available_account'|'attempt_conflict'|'attempt_expired'|
    'fallback_stopped'|'limit_reached',readonly allowance?:Google3DLoadAllowance){super(code);}
}
export class Cesium3DRuntimeService {
  constructor(private readonly pool:DatabasePool,private readonly providers:PlatformProviderAccounts,
    private readonly loads:Pick<Google3DLoadService,'reserve'|'status'>=new Google3DLoadService(pool),
    private readonly fetcher:typeof fetch=fetch){}
  async configuration(){
    const pool=await this.providers.list('cesium-ion');
    const configuration={selectionRevision:pool.selectionRevision,available:orderedProviderAccounts(pool).length>0};
    return {...configuration,allowance:await this.loads.status()};
  }
  async start(actorId:string,raw:unknown,validationOnly=false){
    const input:Cesium3DStartRequest|Cesium3DTestRequest=validationOnly
      ?Cesium3DTestRequestSchema.parse(raw):Cesium3DStartRequestSchema.parse(raw);
    const fingerprint=createHash('sha256').update(canonicalJson({input,validationOnly})).digest('hex');
    const client=await this.pool.connect();
    try{
      await client.query('BEGIN');
      await client.query("SET LOCAL lock_timeout='5s'");
      await client.query("SET LOCAL statement_timeout='8s'");
      await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['cesium-account-start:'+actorId+':'+input.sessionId]);
      const {rows:[existing]}=await client.query<Attempt>(
        'SELECT * FROM rockdev.cesium_3d_attempts WHERE attempt_id=$1',[input.requestId]);
      if(existing&&(existing.actor_id!==actorId||existing.request_fingerprint!==fingerprint))
        throw new CesiumRuntimeError('attempt_conflict');
      if(existing&&existing.expires_at<=new Date())throw new CesiumRuntimeError('attempt_expired');
      const current=await this.providers.list('cesium-ion');
      if(current.selectionRevision!==input.selectionRevision)throw new CesiumRuntimeError('configuration_changed');
      let chosen;
      if(existing){
        chosen=current.accounts.find(a=>a.accountId===existing.account_id&&a.credentialVersion===Number(existing.credential_version)
          &&(a.enabled||existing.validation_only));
      }else if(validationOnly&&'accountId' in input){
        chosen=current.accounts.find(a=>a.accountId===input.accountId&&a.credentialVersion===input.credentialVersion);
      }else{
        const {rows:tried}=await client.query<Attempt>(`SELECT * FROM rockdev.cesium_3d_attempts
          WHERE actor_id=$1 AND session_id=$2 AND selection_revision=$3 ORDER BY created_at`,
          [actorId,input.sessionId,input.selectionRevision]);
        if(tried.length){
          const previous=tried.at(-1)!;
          if(!('previousAttemptId' in input)||input.previousAttemptId!==previous.attempt_id||previous.validation_only||
            (previous.result!=='INVALID'||tried.length>=3))throw new CesiumRuntimeError('fallback_stopped');
          if(previous.expires_at<=new Date())throw new CesiumRuntimeError('attempt_expired');
        }else if('previousAttemptId' in input&&input.previousAttemptId)throw new CesiumRuntimeError('attempt_conflict');
        chosen=orderedProviderAccounts(current,tried.map(a=>a.account_id))[0];
      }
      if(!chosen)throw new CesiumRuntimeError('no_available_account');
      // Retries of the same request re-lease the exact key, never another admission.
      // Holding the admission lock through this bounded broker call ensures that
      // a failed broker exchange cannot leave an unaccounted delivered key.
      if(!existing){
        const allowance=await this.loads.reserve(actorId,client);
        if(!allowance.allowed)throw new CesiumRuntimeError('limit_reached',allowance);
      }
      let endpoint:Cesium3DEndpoint|undefined,failure:Cesium3DFailure|undefined;
      const previousFailure=Cesium3DFailureSchema.safeParse(existing?.result);
      if(previousFailure.success)failure=previousFailure.data;
      else {
      const lease=await this.providers.lease({provider:'cesium-ion',purpose:validationOnly?'VALIDATE':'CESIUM_VIEW',
        accountId:chosen.accountId,expectedCredentialVersion:chosen.credentialVersion,excludedAccountIds:[]});
      if(lease.selectionRevision!==current.selectionRevision||lease.credential.provider!=='cesium-ion')
        throw new CesiumRuntimeError('configuration_changed');
      try{endpoint=await resolveCesiumIonEndpoint(lease.credential.accessToken,this.fetcher);}
      catch(error){if(error instanceof CesiumIonError)failure=error.result;else throw error;}
      }
      const {rows:[attempt]}=existing?{rows:[existing]}:await client.query<Attempt>(`
        INSERT INTO rockdev.cesium_3d_attempts(attempt_id,actor_id,session_id,request_fingerprint,
          selection_revision,account_id,credential_version,validation_only)
        VALUES($1,$2,$3,$4,$5,$6,$7,$8) RETURNING *`,[input.requestId,actorId,input.sessionId,fingerprint,
        current.selectionRevision,chosen.accountId,chosen.credentialVersion,validationOnly]);
      if(failure&&(!existing||existing.result===null))await client.query(
        'UPDATE rockdev.cesium_3d_attempts SET result=$2 WHERE attempt_id=$1 AND result IS NULL',[input.requestId,failure]);
      const response=Cesium3DAttemptSchema.parse({attemptId:attempt!.attempt_id,accountId:chosen.accountId,
        credentialVersion:chosen.credentialVersion,selectionRevision:current.selectionRevision,label:chosen.label,
        ...(endpoint?{endpoint}:{failure}),expiresAt:attempt!.expires_at.toISOString()});
      await client.query('COMMIT');
      // Only the broker can classify a credential as invalid. A browser failure
      // never authorizes account rotation (in particular, not on quota errors).
      await this.providers.observe('cesium-ion',chosen.accountId,{credentialVersion:chosen.credentialVersion,
        result:failure??'VALID',checkedAt:new Date().toISOString(),source:'WORKER'}).catch(()=>undefined);
      return response;
    }catch(error){await client.query('ROLLBACK');throw error;}
    finally{client.release();}
  }
  async observe(actorId:string,raw:unknown){
    const input=Cesium3DObservationSchema.parse(raw);
    // First observation wins. A successful session cannot be turned into a
    // fallback chain by a late callback or by another tab replaying a result.
    const {rows:[attempt]}=await this.pool.query<Attempt>(`UPDATE rockdev.cesium_3d_attempts
      SET result=$3 WHERE attempt_id=$1 AND actor_id=$2 AND expires_at>clock_timestamp()
        AND (result IS NULL OR result=$3) RETURNING *`,[input.attemptId,actorId,input.result]);
    if(!attempt)throw new CesiumRuntimeError('attempt_conflict');
    await this.providers.observe('cesium-ion',attempt.account_id,{credentialVersion:Number(attempt.credential_version),
      result:input.result,checkedAt:new Date().toISOString(),source:'BROWSER'});
  }
}

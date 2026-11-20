import {RockdevOfflineWorkspaceManifestV15Schema,RockdevOfflineSyncBatchV12Schema,RockdevOfflineSyncReceiptV12Schema,type RockdevOfflineSyncBatchV12} from '@topomare/rockdev-contracts';
import {
  RockdevOfflineWorkspaceManifestV11Schema,RockdevOfflineWorkspaceManifestV12Schema,RockdevOfflineWorkspaceManifestV13Schema,
  RockdevOfflineWorkspaceManifestV14Schema,canonicalJson,
  RockdevOfflineSyncBatchV8Schema,
  RockdevOfflineSyncResponseV8Schema,
  type RockdevOfflineSyncBatchV8,
  RockdevOfflineSyncBatchV9Schema,
  RockdevOfflineSyncReceiptV9Schema,
  type RockdevOfflineSyncBatchV9,
  RockdevOfflineSyncBatchV10Schema,RockdevOfflineSyncReceiptV10Schema,type RockdevOfflineSyncBatchV10,
  RockdevOfflineSyncBatchV11Schema,RockdevOfflineSyncReceiptV11Schema,type RockdevOfflineSyncBatchV11,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";
import {IncrementalSha256} from "./sha256-incremental.js";
import { parseServerContract } from "./server-contract.js";
import {OFFLINE_WORKSPACE_INTEGRITY_MESSAGE,verifyOfflineWorkspaceV16,type OfflineWorkspaceV16} from './offline-workspace-verify.js';

async function responseError(response: Response): Promise<Error> {
  try {
    const body = await response.json() as { message?: unknown; error?: unknown };
    const message = typeof body.message === "string" ? body.message
      : typeof body.error === "string" ? body.error : `request failed (${response.status})`;
    return new Error(message);
  } catch {
    return new Error(`request failed (${response.status})`);
  }
}

/** The national V16 workspace is parsed, contract-checked and digest-verified in a short-lived worker, so a first visit's
 * automatic vault download never blocks the page (11-20). A worker that cannot start or answer falls back to the page;
 * a refused workspace is refused the same way on both paths. */
function verifiedWorkspaceV16(text:string):Promise<OfflineWorkspaceV16>{
  if(typeof Worker==='undefined')return Promise.resolve(verifyOfflineWorkspaceV16(JSON.parse(text)));
  return new Promise<OfflineWorkspaceV16>((resolve,reject)=>{
    let worker:Worker;
    try{worker=new Worker(new URL('./offline-workspace-worker.ts',import.meta.url),{type:'module'});}
    catch{resolve(verifyOfflineWorkspaceV16(JSON.parse(text)));return;}
    const fallback=()=>{worker.terminate();try{resolve(verifyOfflineWorkspaceV16(JSON.parse(text)));}catch(error){reject(error);}};
    worker.onerror=event=>{event.preventDefault();fallback();};
    worker.onmessage=(event:MessageEvent<{ok:true;workspace:OfflineWorkspaceV16}|{ok:false;integrity:boolean;message:string}>)=>{
      const result=event.data;
      if(result.ok){worker.terminate();resolve(result.workspace);return;}
      // Contract errors keep their typed form (ServerContractError): the page re-runs the check that throws it.
      if(result.integrity){worker.terminate();reject(new Error(OFFLINE_WORKSPACE_INTEGRITY_MESSAGE));return;}
      fallback();
    };
    worker.postMessage(text);
  });
}

export async function loadOfflineWorkspace(projectId?: string,current:boolean|13|14|15|16=false,trailIds:readonly string[]=[]) {
  const query = new URLSearchParams();
  if (projectId !== undefined) query.set("projectId", projectId);
  const suffix = query.size === 0 ? "" : `?${query.toString()}`;
  const response = await apiRequest(`/${current===16?'v18':current===15?'v17':current===14?'v14':current===13?'v13':current?"v12":"v8"}/rockdev/offline/workspace${suffix}`,...((current===15||current===16)?[{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({trailIds})}]:[]));
  if (!response.ok) throw await responseError(response);
  if(current===16)return verifiedWorkspaceV16(await response.text());
  const body=await response.json();
  if(!current)return parseServerContract(RockdevOfflineWorkspaceManifestV11Schema,body,"offline workspace");
  const workspace=current===15?parseServerContract(RockdevOfflineWorkspaceManifestV15Schema,body,'offline workspace v15'):current===14?parseServerContract(RockdevOfflineWorkspaceManifestV14Schema,body,'offline workspace v14'):
    current===13?parseServerContract(RockdevOfflineWorkspaceManifestV13Schema,body,'offline workspace v13'):
    parseServerContract(RockdevOfflineWorkspaceManifestV12Schema,body,"offline workspace v12");
  const {snapshot,...state}=workspace;
  const digest=new IncrementalSha256().update(new TextEncoder().encode(canonicalJson(state))).digestHex();
  if(digest!==snapshot.stateSha256)throw new Error("Saved workspace integrity check failed. Retry the download.");
  return workspace;
}

export async function submitOfflineFieldBatch(batch:RockdevOfflineSyncBatchV8){
  const input=RockdevOfflineSyncBatchV8Schema.parse({schemaVersion:batch.schemaVersion,
    contract:batch.contract,batchId:batch.batchId,deviceId:batch.deviceId,
    createdAt:batch.createdAt,operations:batch.operations});
  const response=await apiRequest("/v8/rockdev/offline/field-batches",{method:"POST",
    headers:{"content-type":"application/json"},body:JSON.stringify(input)});
  if(!response.ok)throw await responseError(response);
  return parseServerContract(RockdevOfflineSyncResponseV8Schema,await response.json(),"offline field sync");
}

export async function submitOfflineSyncBatchV9(batch:RockdevOfflineSyncBatchV9,signal?:AbortSignal){
  const input=RockdevOfflineSyncBatchV9Schema.parse({schemaVersion:batch.schemaVersion,
    contract:batch.contract,batchId:batch.batchId,deviceId:batch.deviceId,
    createdAt:batch.createdAt,operations:batch.operations});
  const response=await apiRequest("/v9/rockdev/offline/batches",{method:"POST",
    headers:{"content-type":"application/json"},body:JSON.stringify(input),...(signal?{signal}:{})});
  if(!response.ok)throw await responseError(response);
  return parseServerContract(RockdevOfflineSyncReceiptV9Schema,await response.json(),"offline sync v9");
}

export async function submitOfflineSyncBatchV10(batch:RockdevOfflineSyncBatchV10,signal?:AbortSignal){
  const input=RockdevOfflineSyncBatchV10Schema.parse({schemaVersion:batch.schemaVersion,
    contract:batch.contract,batchId:batch.batchId,deviceId:batch.deviceId,createdAt:batch.createdAt,operations:batch.operations});
  const response=await apiRequest('/v10/rockdev/offline/batches',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(input),...(signal?{signal}:{})});
  if(!response.ok)throw await responseError(response);
  return parseServerContract(RockdevOfflineSyncReceiptV10Schema,await response.json(),'offline sync v10');
}

export async function submitOfflineSyncBatchV11(batch:RockdevOfflineSyncBatchV11,signal?:AbortSignal){
  const input=RockdevOfflineSyncBatchV11Schema.parse({schemaVersion:batch.schemaVersion,
    contract:batch.contract,batchId:batch.batchId,deviceId:batch.deviceId,createdAt:batch.createdAt,operations:batch.operations});
  const response=await apiRequest('/v11/rockdev/offline/batches',{method:'POST',
    headers:{'content-type':'application/json'},body:JSON.stringify(input),...(signal?{signal}:{})});
  if(!response.ok)throw await responseError(response);
  return parseServerContract(RockdevOfflineSyncReceiptV11Schema,await response.json(),'offline sync v11');
}

export async function submitOfflineSyncBatchV12(batch:RockdevOfflineSyncBatchV12,signal?:AbortSignal){
  const input=RockdevOfflineSyncBatchV12Schema.parse({schemaVersion:batch.schemaVersion,contract:batch.contract,batchId:batch.batchId,
    deviceId:batch.deviceId,createdAt:batch.createdAt,operations:batch.operations});
  const response=await apiRequest('/v14/rockdev/offline/batches',{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify(input),...(signal?{signal}:{} )});
  if(!response.ok)throw await responseError(response);
  return parseServerContract(RockdevOfflineSyncReceiptV12Schema,await response.json(),'trail sync v12');
}

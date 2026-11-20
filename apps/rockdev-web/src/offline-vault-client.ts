import type {VaultRequestBody,VaultResponse} from './offline-vault-worker-core.js';

/** The page's side of the vault worker. Every function resolves undefined when the worker cannot do the work (no Worker,
 * it failed to start, or it refused): the store then does the same work on the page, which also reports any real error
 * exactly as before. One worker per page, created on first use. */
type Opened=NonNullable<Extract<VaultResponse,{ok:true}>['opened']>;
let worker:Worker|null|undefined,next=1;
const pending=new Map<number,(response:VaultResponse|undefined)=>void>();
function vaultWorker():Worker|null{
  if(worker!==undefined)return worker;
  if(typeof Worker==='undefined')return worker=null;
  try{
    const created=new Worker(new URL('./offline-vault-worker.ts',import.meta.url),{type:'module'});
    created.onmessage=(event:MessageEvent<VaultResponse>)=>{const done=pending.get(event.data.id);pending.delete(event.data.id);done?.(event.data);};
    created.onerror=event=>{event.preventDefault();worker=null;created.terminate();for(const done of pending.values())done(undefined);pending.clear();};
    return worker=created;
  }catch{return worker=null;}
}
function ask(request:VaultRequestBody,transfer:Transferable[]=[]):Promise<VaultResponse|undefined>{
  const target=vaultWorker();if(!target)return Promise.resolve(undefined);
  const id=next++;
  return new Promise(resolve=>{
    // A worker that never answers must not hold the vault: after two minutes the page does the work itself.
    const timer=setTimeout(()=>{if(pending.delete(id))resolve(undefined);},120_000);
    pending.set(id,response=>{clearTimeout(timer);resolve(response);});
    try{target.postMessage({...request,id},transfer);}catch{clearTimeout(timer);pending.delete(id);resolve(undefined);}});
}
export async function openSnapshotOffThread(key:CryptoKey,record:{iv:ArrayBuffer;ciphertext:ArrayBuffer}):Promise<Opened|undefined>{
  const response=await ask({op:'open',key,iv:record.iv,ciphertext:record.ciphertext});
  return response?.ok?response.opened:undefined;
}
export async function sealSnapshotOffThread(key:CryptoKey,snapshot:unknown):Promise<{iv:ArrayBuffer;ciphertext:ArrayBuffer}|undefined>{
  const response=await ask({op:'seal',key,snapshot});
  return response?.ok?response.sealed:undefined;
}
/** A downloaded national workspace, verified off the page: the workspace, `integrity` when its digest is refused (the page
 * refuses it the same way), or undefined when the worker could not do it (the page then verifies it itself). */
export async function verifyWorkspaceOffThread(text:string):Promise<{workspace:NonNullable<Extract<VaultResponse,{ok:true}>['verified']>}|{integrity:true}|undefined>{
  const response=await ask({op:'verify',text});
  if(response?.ok&&response.verified)return {workspace:response.verified};
  return response&&!response.ok&&response.integrity?{integrity:true}:undefined;
}
/** For tests only. */
export function resetVaultWorker(){worker=undefined;pending.clear();}

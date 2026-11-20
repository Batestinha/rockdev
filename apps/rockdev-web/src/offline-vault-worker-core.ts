import {decodeSavedSnapshot,encodeSavedSnapshot} from './offline-storage.js';
import {OFFLINE_WORKSPACE_INTEGRITY_MESSAGE,verifyOfflineWorkspaceV16,type OfflineWorkspaceV16} from './offline-workspace-verify.js';

/** One vault worker request: open (decrypt + parse + upgrade) or seal (validate + serialize + encrypt) the saved snapshot. */
/** open: decrypt + parse + upgrade the saved snapshot; seal: validate + serialize + encrypt it; verify: parse and check a
 * downloaded national workspace (offline-workspace-verify.ts). One worker for all three keeps one extra bundle in the build. */
export type VaultRequestBody={op:'open';key:CryptoKey;iv:ArrayBuffer;ciphertext:ArrayBuffer}|{op:'seal';key:CryptoKey;snapshot:unknown}|{op:'verify';text:string};
export type VaultRequest=VaultRequestBody&{id:number};
export type VaultResponse={id:number;ok:true;opened?:ReturnType<typeof decodeSavedSnapshot>;sealed?:{iv:ArrayBuffer;ciphertext:ArrayBuffer};verified?:OfflineWorkspaceV16}|{id:number;ok:false;message:string;integrity?:boolean};

export async function handleVaultRequest(request:VaultRequest):Promise<{response:VaultResponse;transfer:Transferable[]}>{
  try{
    if(request.op==='verify')return {response:{id:request.id,ok:true,verified:verifyOfflineWorkspaceV16(JSON.parse(request.text))},transfer:[]};
    if(request.op==='open'){
      const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:request.iv},request.key,request.ciphertext);
      return {response:{id:request.id,ok:true,opened:decodeSavedSnapshot(plaintext)},transfer:[]};
    }
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},request.key,encodeSavedSnapshot(request.snapshot));
    return {response:{id:request.id,ok:true,sealed:{iv:iv.buffer,ciphertext}},transfer:[iv.buffer,ciphertext]};
  }catch(error){
    const message=error instanceof Error?error.message:'Offline vault work failed';
    return {response:{id:request.id,ok:false,message,...(message===OFFLINE_WORKSPACE_INTEGRITY_MESSAGE?{integrity:true}:{})},transfer:[]};
  }
}

import {decodeSavedSnapshot,encodeSavedSnapshot} from './offline-storage.js';

/** One vault worker request: open (decrypt + parse + upgrade) or seal (validate + serialize + encrypt) the saved snapshot. */
export type VaultRequestBody={op:'open';key:CryptoKey;iv:ArrayBuffer;ciphertext:ArrayBuffer}|{op:'seal';key:CryptoKey;snapshot:unknown};
export type VaultRequest=VaultRequestBody&{id:number};
export type VaultResponse={id:number;ok:true;opened?:ReturnType<typeof decodeSavedSnapshot>;sealed?:{iv:ArrayBuffer;ciphertext:ArrayBuffer}}|{id:number;ok:false;message:string};

export async function handleVaultRequest(request:VaultRequest):Promise<{response:VaultResponse;transfer:Transferable[]}>{
  try{
    if(request.op==='open'){
      const plaintext=await crypto.subtle.decrypt({name:'AES-GCM',iv:request.iv},request.key,request.ciphertext);
      return {response:{id:request.id,ok:true,opened:decodeSavedSnapshot(plaintext)},transfer:[]};
    }
    const iv=crypto.getRandomValues(new Uint8Array(12));
    const ciphertext=await crypto.subtle.encrypt({name:'AES-GCM',iv},request.key,encodeSavedSnapshot(request.snapshot));
    return {response:{id:request.id,ok:true,sealed:{iv:iv.buffer,ciphertext}},transfer:[iv.buffer,ciphertext]};
  }catch(error){
    return {response:{id:request.id,ok:false,message:error instanceof Error?error.message:'Offline vault work failed'},transfer:[]};
  }
}

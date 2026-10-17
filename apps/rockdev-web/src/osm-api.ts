import {apiRequest} from '@topomare/rockdev-web-ui';
export async function osmRequest(path:string,body?:unknown,method=body===undefined?'GET':'POST',version=1):Promise<unknown>{
 const r=await apiRequest(`/v${version}/rockdev/`+path,{method,redirect:'error',cache:'no-store',signal:AbortSignal.timeout(60000),...(body!==undefined?{headers:{'content-type':'application/json'},body:JSON.stringify(body)}:{})});
 const reader=r.body?.getReader();if(!reader)throw Error('The contribution service returned no response.');let length=0;const parts:Uint8Array[]=[];
 try{for(;;){const part=await reader.read();if(part.done)break;length+=part.value.length;if(length>16*1024**2)throw Error('The contribution response is too large.');parts.push(part.value);}}
 finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
 const bytes=new Uint8Array(length);let offset=0;for(const p of parts){bytes.set(p,offset);offset+=p.length;}
 let value:unknown;try{value=JSON.parse(new TextDecoder().decode(bytes));}catch{throw Error(`The contribution service is unavailable (${r.status}). Your saved work is retained.`);}
 if(!r.ok)throw Error(typeof (value as {message?:unknown})?.message==='string'?(value as {message:string}).message:`The contribution request failed (${r.status}).`);return value;
}

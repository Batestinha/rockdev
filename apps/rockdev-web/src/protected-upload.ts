import {RockdevPhotoUploadIntentResponseSchema,RockdevProtectedUploadStatusV1Schema,
  ROCKDEV_UPLOAD_CHUNK_BYTES,type RockdevPhotoUploadIntentResponse} from "@topomare/rockdev-contracts";
import {IncrementalSha256} from "./sha256-incremental.js";

const digest=(bytes:Uint8Array)=>new IncrementalSha256().update(bytes).digestHex();

/** The gateway is the restart checkpoint. A client always verifies its retained
 * part digests before skipping bytes, including after a lost acknowledgement. */
export async function uploadProtectedPhotoParts(input:RockdevPhotoUploadIntentResponse,bytes:Uint8Array,
  options:{signal?:AbortSignal;onProgress?:(received:number,total:number)=>void}={}){
  const intent=RockdevPhotoUploadIntentResponseSchema.parse(input),url=new URL(intent.uploadUrl);
  if(!url.pathname.endsWith(`/v1/uploads/${intent.uploadId}/content`)||url.username||url.password||url.hash||url.protocol!=="https:")
    throw new Error("The protected upload address is invalid");
  if(digest(bytes)!==intent.requiredHeaders["x-topomare-content-sha256"])
    throw new Error("The saved photo failed its integrity check");
  const requestOptions=()=>({credentials:"omit" as const,referrerPolicy:"no-referrer" as const,cache:"no-store" as const,
    signal:options.signal?AbortSignal.any([options.signal,AbortSignal.timeout(60_000)]):AbortSignal.timeout(60_000)});
  const partDigests=new Map<number,string>();
  const partDigest=(index:number)=>{
    let value=partDigests.get(index);
    if(!value){value=digest(bytes.subarray(index*ROCKDEV_UPLOAD_CHUNK_BYTES,(index+1)*ROCKDEV_UPLOAD_CHUNK_BYTES));partDigests.set(index,value);}
    return value;
  };
  const statusUrl=new URL(url);statusUrl.pathname=statusUrl.pathname.replace(/content$/u,"chunks");
  const read=async(response:Response)=>{
    if(!response.ok)throw new Error(`Protected upload needs retry (${response.status})`);
    const reader=response.body?.getReader();if(!reader)throw new Error("Protected upload status is empty");
    let text="",length=0;const decoder=new TextDecoder();
    try{for(;;){const chunk=await reader.read();if(chunk.done)break;
      length+=chunk.value.length;if(length>262_144){await reader.cancel();throw new Error("Protected upload status exceeds its bounds");}
      text+=decoder.decode(chunk.value,{stream:true});
    }text+=decoder.decode();}finally{reader.releaseLock();}
    const status=RockdevProtectedUploadStatusV1Schema.parse(JSON.parse(text));
    if(status.uploadId!==intent.uploadId||status.totalByteSize!==bytes.length)
      throw new Error("Protected upload status belongs to another photo");
    for(const chunk of status.received){
      if(partDigest(chunk.index)!==chunk.sha256)
        throw new Error("A saved upload chunk failed its integrity check");
    }
    options.onProgress?.(status.staged?bytes.length:status.received.reduce((sum,chunk)=>sum+chunk.byteSize,0),bytes.length);
    return status;
  };
  let status=await read(await fetch(statusUrl,requestOptions()));
  if(status.staged)return;
  const received=new Set(status.received.map(chunk=>chunk.index));
  for(let index=0;index<Math.ceil(bytes.length/ROCKDEV_UPLOAD_CHUNK_BYTES);index++){
    if(received.has(index))continue;
    const start=index*ROCKDEV_UPLOAD_CHUNK_BYTES,part=bytes.subarray(start,Math.min(start+ROCKDEV_UPLOAD_CHUNK_BYTES,bytes.length));
    const partUrl=new URL(statusUrl);partUrl.pathname+=`/${index}`;
    status=await read(await fetch(partUrl,{...requestOptions(),method:"PUT",headers:{...intent.requiredHeaders,
      "content-range":`bytes ${start}-${start+part.length-1}/${bytes.length}`,"x-topomare-chunk-sha256":partDigest(index)},
      body:Uint8Array.from(part)}));
  }
  // All chunks can exist after a gateway crash just before assembly. Replaying
  // the last immutable part completes that checkpoint without changing identity.
  if(!status.staged){
    const index=Math.ceil(bytes.length/ROCKDEV_UPLOAD_CHUNK_BYTES)-1,start=index*ROCKDEV_UPLOAD_CHUNK_BYTES,part=bytes.subarray(start);
    const partUrl=new URL(statusUrl);partUrl.pathname+=`/${index}`;
    status=await read(await fetch(partUrl,{...requestOptions(),method:"PUT",headers:{...intent.requiredHeaders,
      "content-range":`bytes ${start}-${bytes.length-1}/${bytes.length}`,"x-topomare-chunk-sha256":partDigest(index)},body:Uint8Array.from(part)}));
  }
  if(!status.staged)throw new Error("The protected photo has not finished staging");
}

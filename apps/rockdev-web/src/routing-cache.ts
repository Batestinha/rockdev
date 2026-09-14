const MAXIMUM_BYTES=128*1024**2;
const MAXIMUM_ENTRIES=512;

/** Only the evictable routing cache belongs here; selected offline packs have
 * a separate store and are never removed to make room for online browsing. */
export async function retainRoutingBytes(cache:Cache,url:string,bytes:Uint8Array):Promise<void> {
  if(bytes.byteLength>MAXIMUM_BYTES)return;
  const entries: {request:Request;bytes:number;used:number}[]=[];
  let total=0;
  for(const request of await cache.keys()) {
    if(request.url===url)continue;
    const response=await cache.match(request),size=Number(response?.headers.get("content-length")??"NaN");
    if(!Number.isSafeInteger(size)||size<=0||size>MAXIMUM_BYTES){await cache.delete(request);continue;}
    entries.push({request,bytes:size,used:Number(response?.headers.get("x-rockdev-used-at")??0)});total+=size;
  }
  entries.sort((a,b)=>a.used-b.used||a.request.url.localeCompare(b.request.url));
  while(total+bytes.byteLength>MAXIMUM_BYTES||entries.length>=MAXIMUM_ENTRIES) {
    const oldest=entries.shift();if(!oldest)return;
    await cache.delete(oldest.request);total-=oldest.bytes;
  }
  await cache.put(url,new Response(Uint8Array.from(bytes).buffer,{headers:{"content-type":"application/x-protobuf",
    "content-length":String(bytes.byteLength),"x-rockdev-used-at":String(Date.now()),"cache-control":"public, max-age=31536000, immutable"}}));
}

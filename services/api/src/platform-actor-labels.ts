import {RockdbServiceOriginSchema,RockdevActorLabelsRequestSchema,RockdevActorLabelsResponseSchema} from '@topomare/rockdev-contracts';
import type {PlatformServiceTokenProvider} from './platform-rockdev-authorization-provider.js';

// 100 display names of 240 characters can exceed 16 KiB, especially when JSON
// escapes Unicode/control characters. Keep a bounded buffer above that maximum.
const maxResponseBytes=256*1024;

async function boundedJsonBody(response:Response):Promise<string>{
  if(Number(response.headers.get('content-length'))>maxResponseBytes)
    throw new Error('Platform actor label response too large');
  if(!response.body)throw new Error('Platform actor label response is empty');
  const reader=response.body.getReader();
  const chunks:Uint8Array[]=[];
  let size=0;
  try{
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      size+=value.byteLength;
      if(size>maxResponseBytes)throw new Error('Platform actor label response too large');
      chunks.push(value);
    }
  }catch(error){await reader.cancel().catch(()=>undefined);throw error;}
  finally{reader.releaseLock();}
  return Buffer.concat(chunks.map(chunk=>Buffer.from(chunk)),size).toString('utf8');
}

export class HttpPlatformActorLabels {
  private readonly origin:string;
  constructor(origin:string,private readonly token:PlatformServiceTokenProvider,
    private readonly timeoutMs=5000,private readonly fetcher:typeof fetch=fetch){
    this.origin=RockdbServiceOriginSchema.parse(origin);
  }
  async lookup(ids:string[]) {
    const request=RockdevActorLabelsRequestSchema.parse({ids:[...new Set(ids)]});
    if(request.ids.length===0)return [];
    // The configured RockDev origin exposes Platform through this gateway path.
    const response=await this.fetcher(`${this.origin}/platform-api/internal/v1/rockdev/actor-labels`,{
      method:'POST',redirect:'error',signal:AbortSignal.timeout(this.timeoutMs),
      headers:{authorization:`Bearer ${await this.token()}`,'content-type':'application/json',accept:'application/json'},
      body:JSON.stringify(request),
    });
    if(!response.ok||response.headers.get('content-type')?.split(';',1)[0]!=='application/json')
      throw new Error(`Platform actor labels unavailable (${response.status})`);
    const body=await boundedJsonBody(response);
    const labels=RockdevActorLabelsResponseSchema.parse(JSON.parse(body)).labels;
    const requested=new Set(request.ids);
    if(labels.some(label=>!requested.has(label.id)))throw new Error('Platform returned an unrequested actor label');
    if(new Set(labels.map(label=>label.id)).size!==labels.length)throw new Error('Platform repeated an actor label');
    return labels;
  }
}

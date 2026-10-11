import {NavigationRequestSchema,valhallaRequest,areaContains,type RockdevGeoJsonArea} from '@topomare/rockdev-contracts';
import {z} from 'zod';

const RouteResponseSchema=z.object({code:z.literal('Ok'),routes:z.array(z.object({
  geometry:z.string().min(2).max(2*1024**2),distance:z.number().finite().nonnegative(),duration:z.number().finite().nonnegative(),
  legs:z.array(z.object({steps:z.array(z.object({geometry:z.string().max(2*1024**2),
    distance:z.number().finite().nonnegative(),duration:z.number().finite().nonnegative(),
    maneuver:z.object({location:z.tuple([z.number().min(-180).max(180),z.number().min(-90).max(90)]),type:z.string().max(100)}).passthrough(),
  }).passthrough()).max(20000)}).passthrough()).max(1024),
}).passthrough()).min(1).max(4)}).passthrough();

export class NavigationError extends Error {
  constructor(readonly status:number,readonly code:string,message:string){super(message);}
}
export class NavigationService {
  private active=0;
  constructor(private readonly origin:string,private readonly request:typeof fetch=fetch,private readonly coverage?:RockdevGeoJsonArea){}
  async route(input:unknown){
    const command=NavigationRequestSchema.parse(input);
    if(this.coverage&&![command.origin,command.destination].every(point=>areaContains(this.coverage!,point)))
      throw new NavigationError(422,'outside_routing_coverage','Both points must be inside Rockdev routing coverage');
    if(this.active>=4)throw new NavigationError(429,'routing_busy','Routing is busy; try again shortly');
    this.active++;
    try{
      const response=await this.request(new URL('/route',this.origin),{method:'POST',headers:{'content-type':'application/json'},
        body:JSON.stringify(valhallaRequest(command)),signal:AbortSignal.timeout(15_000),redirect:'error'});
      if(!response.body)throw new NavigationError(502,'routing_unavailable','Routing returned no response');
      const reader=response.body.getReader(),chunks:Uint8Array[]=[];let size=0;
      try{for(;;){const part=await reader.read();if(part.done)break;size+=part.value.byteLength;
        if(size>4*1024**2)throw new NavigationError(502,'routing_response_too_large','Route exceeds the response limit');chunks.push(part.value);}}
      catch(error){await reader.cancel().catch(()=>undefined);throw error;}finally{reader.releaseLock();}
      const value:unknown=JSON.parse(Buffer.concat(chunks).toString('utf8'));
      if(!response.ok)throw new NavigationError(response.status===400?422:502,'route_unavailable','No route is available for these points and travel mode');
      const parsed=RouteResponseSchema.safeParse(value);
      if(!parsed.success)
        throw new NavigationError(502,'routing_invalid_response','Routing returned an invalid route');
      return parsed.data;
    }catch(error){if(error instanceof NavigationError)throw error;
      throw new NavigationError(503,'routing_unavailable','Routing is temporarily unavailable');}
    finally{this.active--;}
  }
}

import {z} from 'zod';
import {CESIUM_PHOTOREALISTIC_ASSET_ID,Cesium3DEndpointSchema,type Cesium3DFailure} from '@topomare/rockdev-contracts';

export class CesiumIonError extends Error {
  constructor(readonly result:Cesium3DFailure){super('Cesium ion endpoint unavailable');}
}
const IonEndpointSchema=z.object({
  type:z.literal('3DTILES'),externalType:z.literal('3DTILES'),
  options:z.object({url:z.string().max(8192)}),
  attributions:z.array(z.object({html:z.string().min(1).max(4096),collapsible:z.boolean().optional()})).max(16),
});
/** Fixed-origin, fixed-asset, bounded broker. Do not log upstream bodies/URLs:
 * Google's resolved URL itself contains a delegated streaming credential. */
export async function resolveCesiumIonEndpoint(accessToken:string,fetcher:typeof fetch=fetch){
  try{
    const response=await fetcher(`https://api.cesium.com/v1/assets/${CESIUM_PHOTOREALISTIC_ASSET_ID}/endpoint`,{
      headers:{authorization:`Bearer ${accessToken}`,accept:'application/json'},
      redirect:'error',signal:AbortSignal.timeout(5000),
    });
    if(!response.ok){
      await response.body?.cancel();
      throw new CesiumIonError(response.status===401||response.status===403?'INVALID':
        response.status===429?'QUOTA_EXCEEDED':response.status>=500?'NETWORK_ERROR':'PROVIDER_DRIFT');
    }
    const reader=response.body?.getReader();if(!reader)throw new CesiumIonError('PROVIDER_DRIFT');
    const parts:Uint8Array[]=[];let length=0;
    try{for(;;){const part=await reader.read();if(part.done)break;
      length+=part.value.length;if(length>65536)throw new CesiumIonError('PROVIDER_DRIFT');parts.push(part.value);}}
    finally{await reader.cancel().catch(()=>undefined);reader.releaseLock();}
    const endpoint=IonEndpointSchema.parse(JSON.parse(Buffer.concat(parts,length).toString('utf8')));
    return Cesium3DEndpointSchema.parse({url:endpoint.options.url,
      attributions:endpoint.attributions.map(a=>({html:a.html,showOnScreen:!a.collapsible}))});
  }catch(error){
    if(error instanceof CesiumIonError)throw error;
    throw new CesiumIonError(error instanceof z.ZodError||error instanceof SyntaxError?'PROVIDER_DRIFT':'NETWORK_ERROR');
  }
}

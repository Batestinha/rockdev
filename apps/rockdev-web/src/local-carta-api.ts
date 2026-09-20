import {offlineCarta,offlineCartaArtifact} from './offline-geology.js';
import {LocalCartaResponseSchema} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';
export const cartaArtifactUrl=(revision:string,sha256:string,offline=false)=>offline?(offlineCartaArtifact(sha256)??''):`/api/v1/rockdev/geology/releases/${revision}/artifacts/${sha256}`;
export async function loadLocalCarta(code:string,signal?:AbortSignal,offline=false){
  if(offline)return offlineCarta(code);
  const response=await apiRequest(`/v1/rockdev/geology/local-sheets/${encodeURIComponent(code)}`,{cache:'no-store',...(signal?{signal}:{})});
  if(response.status===404)return null;
  if(!response.ok)throw Error(`Local carta unavailable (${response.status})`);
  return LocalCartaResponseSchema.parse(await response.json());
}

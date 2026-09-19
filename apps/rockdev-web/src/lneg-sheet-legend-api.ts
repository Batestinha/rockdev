import {LnegSheetCodeSchema,LnegSheetLegendResponseSchema} from '@topomare/rockdev-contracts';
import {apiRequest} from '@topomare/rockdev-web-ui';

export async function loadLnegSheetLegend(code:string,signal?:AbortSignal,
  request:(path:string,init:RequestInit)=>Promise<Response>=apiRequest){
  const safe=LnegSheetCodeSchema.parse(code);
  const response=await request(`/v4/rockdev/geology/sheets/${encodeURIComponent(safe)}/legend`,
    {...(signal?{signal}:{}),cache:'no-store'});
  if(!response.ok)throw new Error(`Sheet legend unavailable (${response.status})`);
  return LnegSheetLegendResponseSchema.parse(await response.json());
}

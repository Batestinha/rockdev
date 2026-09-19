import {apiRequest} from '@topomare/rockdev-web-ui';
import {z} from 'zod';

const LnegLegendSchema=z.object({source:z.string().max(120),scale:z.number().int().positive(),note:z.string().max(1000),
  items:z.array(z.object({label:z.string().max(500),image:z.string().regex(/^data:image\/png;base64,[A-Za-z0-9+/]*={0,2}$/u).max(16500)}).strict()).max(100)}).strict();
export type LnegLegend=z.infer<typeof LnegLegendSchema>;
export async function loadLnegLegend(signal?:AbortSignal) {
  const response=await apiRequest('/v4/rockdev/map-layers/lneg/legend',{...(signal?{signal}:{}),cache:'no-store'});
  if(!response.ok)throw new Error(`Geological legend unavailable (${response.status})`);
  return LnegLegendSchema.parse(await response.json());
}

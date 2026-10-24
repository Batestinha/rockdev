import {DrawingRenderedPresentationSchema} from '@topomare/rockdev-contracts';

/** Keep lists bound to the visible verified PNG. New, undrawn problems follow
 * its numbered routes until their first drawing produces a new presentation. */
export function problemNumbers(lines:readonly {id:string;stableCode:string}[],proof:unknown):Map<string,number>{
  const presentation=DrawingRenderedPresentationSchema.safeParse(proof&&typeof proof==='object'&&'presentation' in proof?proof.presentation:undefined);
  const active=new Set(lines.map(line=>line.id)),numbers=new Map<string,number>();
  if(presentation.success)for(const route of presentation.data.routes)if(active.has(route.lineId))numbers.set(route.lineId,route.number);
  let next=Math.max(0,...numbers.values());
  for(const line of [...lines].sort((a,b)=>a.stableCode.localeCompare(b.stableCode,undefined,{numeric:true})||a.id.localeCompare(b.id)))
    if(!numbers.has(line.id))numbers.set(line.id,++next);
  return numbers;
}

import type {ScanningPlan,ScanningPlanStatus,ScanningManualOrderRequestSchema} from '@topomare/rockdev-contracts';
import type {z} from 'zod';

export type ScanningQueueRow={kind:'stage';id:string}|{kind:'manual';id:string};
type Batch=ScanningPlanStatus['manualBatches'][number];
export function scanningQueueRows(plan:ScanningPlan,batches:readonly Batch[]):ScanningQueueRow[]{
  const roots=plan.stages.filter(s=>s.parentId===null),ids=new Set(roots.map(s=>s.id));
  const manual=batches.filter(b=>!b.completedAt).slice().sort((a,b)=>(a.queuePosition??0)-(b.queuePosition??0)||a.createdAt.localeCompare(b.createdAt)||a.id.localeCompare(b.id));
  const slot=(b:Batch)=>{const id=b.afterStageId===undefined?plan.manual.afterStageId:b.afterStageId;return id&&ids.has(id)?id:null;};
  const rows:ScanningQueueRow[]=manual.filter(b=>slot(b)===null).map(b=>({kind:'manual',id:b.id}));
  for(const stage of roots){rows.push({kind:'stage',id:stage.id});rows.push(...manual.filter(b=>slot(b)===stage.id).map(b=>({kind:'manual' as const,id:b.id})));}
  return rows;
}
export function moveManualQueueRow(rows:readonly ScanningQueueRow[],id:string,delta:number):z.infer<typeof ScanningManualOrderRequestSchema>['order']{
  const next=[...rows],index=next.findIndex(r=>r.kind==='manual'&&r.id===id),target=index+delta;
  if(index<0||target<0||target>=next.length)throw Error('Manual batch cannot move beyond the queue');
  [next[index],next[target]]=[next[target]!,next[index]!];
  let afterStageId:string|null=null;
  return next.flatMap(row=>row.kind==='stage'?(afterStageId=row.id,[]):[{manualRequestId:row.id,afterStageId}]);
}

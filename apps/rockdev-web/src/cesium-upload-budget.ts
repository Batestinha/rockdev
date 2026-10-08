import type {Viewer} from 'cesium';

type Scheduler={_budgets:Array<{readonly total:number;_total:number}>;_totalBudget:number};

/** Cesium 1.146 allows 50 ms of GPU resource creation per frame by default.
 * During navigation let the native scheduler spread that work across frames;
 * its progress/priority rules remain unchanged. The pinned private seam is
 * exercised against the real scheduler in tests. No global engine mutation. */
export function cesiumUploadBudget(viewer:Viewer){
  const candidate=(viewer.scene as unknown as {jobScheduler?:Scheduler}).jobScheduler;
  const scheduler=candidate&&candidate._budgets?.length===3&&Number.isFinite(candidate._totalBudget)&&
    candidate._budgets.every(b=>Number.isFinite(b._total)&&b._total>0&&b.total===b._total)?candidate:undefined;
  const totals=scheduler?._budgets.map(b=>b.total),total=scheduler?._totalBudget;
  let disposed=false;
  const setMoving=(moving:boolean)=>{
    if(!scheduler||!totals||total===undefined||disposed)return;
    scheduler._budgets.forEach((b,i)=>{b._total=moving?Math.min(2,totals[i]!):totals[i]!;});
    scheduler._totalBudget=moving?scheduler._budgets.reduce((sum,b)=>sum+b.total,0):total;
  };
  return {setMoving,snapshot:()=>scheduler?._totalBudget,dispose:()=>{setMoving(false);disposed=true;}};
}

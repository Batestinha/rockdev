import {describe,it,expect} from 'vitest';
import {ScanningPlanSchema,type ScanningPlanStatus} from '@topomare/rockdev-contracts';
import {scanningQueueRows,moveManualQueueRow} from '../src/scanning-plan-order.js';
const id=(n:number)=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const plan=ScanningPlanSchema.parse({schemaVersion:1,name:'Order',origin:[-9,38],manual:{afterStageId:id(1)},requiredModalities:['LIDAR'],stages:[
  {id:id(1),parentId:null,name:'First',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
  {id:id(2),parentId:null,name:'Second',kind:'STAGE',enabled:true,selector:{kind:'REMAINING'}},
]});
const batch=(n:number,afterStageId:string|null,queuePosition:number):ScanningPlanStatus['manualBatches'][number]=>({id:id(n),createdAt:'2026-10-06T09:29:15Z',completedAt:null,pauseAfterCompletion:false,
  total:1,resolved:0,scanned:0,skipped:0,unavailable:0,blocked:0,partial:0,excludedSquareMetres:0,afterStageId,queuePosition});
describe('manual batches in the automatic plan',()=>{
  it('shows actual execution order and excludes finished history',()=>{
    const rows=scanningQueueRows(plan,[batch(3,null,1),batch(4,id(1),0),{...batch(5,null,2),completedAt:'2026-10-06T09:30:00Z'}]);
    expect(rows.map(r=>r.id)).toEqual([id(3),id(1),id(4),id(2)]);
    expect(moveManualQueueRow(rows,id(4),-1)).toEqual([{manualRequestId:id(3),afterStageId:null},{manualRequestId:id(4),afterStageId:null}]);
    expect(moveManualQueueRow(rows,id(3),1)).toEqual([{manualRequestId:id(3),afterStageId:id(1)},{manualRequestId:id(4),afterStageId:id(1)}]);
  });
  it('swaps batches within a slot and handles removed stages and bounds',()=>{
    const rows=scanningQueueRows(plan,[batch(3,id(9),0),batch(4,null,1)]);
    expect(moveManualQueueRow(rows,id(4),-1)).toEqual([{manualRequestId:id(4),afterStageId:null},{manualRequestId:id(3),afterStageId:null}]);
    expect(()=>moveManualQueueRow(rows,id(3),-1)).toThrow();
  });
});

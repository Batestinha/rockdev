import {describe,expect,it} from 'vitest';
import {PrioritySelectionResultSchema,ScanningManualRequestSchema,ScanningSelectionCommandSchema,
  ScanningSourceConfigureRequestSchema} from '../src/index.js';

const id=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
describe('manual scanning selection contracts',()=>{
  it('has no semantic cell limit on legacy recovery or persistent replacement commands',()=>{
    const cells=Array.from({length:1_001},(_,x)=>({x:x%1000,y:Math.floor(x/1000)}));
    expect(ScanningManualRequestSchema.parse({requestId:id(1),cells}).cells).toHaveLength(1_001);
    expect(ScanningSelectionCommandSchema.parse({action:'REPLACE_CELLS',requestId:id(2),selectionId:id(3),expectedRevision:1,cells}).cells).toHaveLength(1_001);
    expect(PrioritySelectionResultSchema.parse({count:1_001,limit:null,oversized:false,
      cells:cells.map(cell=>({...cell,id:`512:${cell.x}:${cell.y}`,geometry:{type:'Polygon',coordinates:[[[0,0],[1,0],[1,1],[0,0]]]}}))}).cells).toHaveLength(1_001);
  });
  it('accepts arbitrary adapter keys and does not encode dataset names',()=>{
    const configured=ScanningSourceConfigureRequestSchema.parse({requestId:id(4),expectedRevision:0,id:id(5),
      key:'operator.interest.boundaries',label:'Any operator dataset',adapter:{key:'future-ogc-adapter',kind:'LIVE_SERVICE',config:{collection:'custom'}},
      refreshDays:30,enabled:true});
    expect(configured.adapter.key).toBe('future-ogc-adapter');expect(configured.refreshDays).toBe(30);
  });
  it('defaults both contextual filters on',()=>{
    const selection=ScanningSelectionCommandSchema.parse({action:'CREATE',requestId:id(6),selectionId:id(7),name:'Free selection'});
    expect(selection).toMatchObject({kind:'FRESH',filters:{geology:true,settlements:true},pauseAfterCompletion:false});
  });
});

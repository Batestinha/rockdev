import assert from 'node:assert/strict';
import {ScanningSelectionSchema,ScanningSelectionListSchema,ScanningSelectionCommandSchema,
  ScanningSelectionMutationResponseSchema,ScanningSelectionOrderRequestSchema,
  ScanningSelectionQueueControlRequestSchema,ScanningSelectionCellPageSchema,
  ScannerDetectorStatusV1Schema,SCANNER_MODULAR_POLICY} from '@topomare/rockdev-contracts';
export function currentScannerDetectorStatus(){
  return ScannerDetectorStatusV1Schema.parse({schemaVersion:1,contract:'rockdev.scanner-detector-status.v1',policy:SCANNER_MODULAR_POLICY,
    detectors:['STEEP_FACES','HEIGHT_DISCONTINUITIES','ISOLATED_RELIEF','COMPLEX_CLUSTERS','ROCKFALL_RECEIVING','WEATHERED_BEDROCK']
      .map(id=>({id,enabled:false,qualificationSha256:null,qualification:null}))});
}
const id=n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
export function createCurrentScanningFixture(){
let generation=1,paused=false,firstReplace=true,firstQueue=true;
const selections=[1,2,3].map((n)=>ScanningSelectionSchema.parse({id:id(70+n),name:`Fixture selection ${n}`,
  kind:'FRESH',state:n===3?'COMPLETED':'QUEUED',filters:{geology:true,settlements:true},pauseAfterCompletion:false,revision:1,
  queuePosition:n===3?null:n-1,cellCount:1,resolvedCount:n===3?1:0,preparedCount:1,preparing:false,sourceCount:0,featureCount:0,
  createdAt:'2026-10-09T10:00:00.000Z',updatedAt:'2026-10-09T10:00:00.000Z',completedAt:n===3?'2026-10-09T10:01:00.000Z':null,activeBatchId:null}));
const cells=new Map(selections.map(selection=>[selection.id,[{x:-164,y:-266}]]));
const currentScanningStatus=()=>ScanningSelectionListSchema.parse({schemaVersion:2,queueGeneration:generation,queuePaused:paused,
  items:[...selections].sort((a,b)=>(a.queuePosition??1000)-(b.queuePosition??1000)),nextCursor:null});
function currentSelectionCells(query,nativeCells){
  const selection=selections.find(item=>item.id===query.get('selectionId'));assert(selection);
  return ScanningSelectionCellPageSchema.parse({schemaVersion:2,selectionId:selection.id,revision:selection.revision,
    total:cells.get(selection.id)?.length??0,nextCursor:null,
    items:(cells.get(selection.id)??[]).map(cell=>({...cell,state:'DRAFT',geometry:nativeCells.find(value=>value.i===cell.x&&value.j===cell.y).geometry}))});
}
function currentScanningMutation(path,raw){
  if(path.endsWith('/order')){
    const body=ScanningSelectionOrderRequestSchema.parse(raw);assert.equal(body.expectedGeneration,generation);
    assert.deepEqual([...body.selectionIds].sort(),selections.filter(item=>['QUEUED','PAUSED'].includes(item.state)).map(item=>item.id).sort());
    body.selectionIds.forEach((id,position)=>{selections.find(item=>item.id===id).queuePosition=position;});generation++;
    return {queueGeneration:generation};
  }
  if(path.endsWith('/control')){
    const body=ScanningSelectionQueueControlRequestSchema.parse(raw);assert.equal(body.expectedGeneration,generation);
    paused=body.paused;return {queueGeneration:++generation,queuePaused:paused};
  }
  const body=ScanningSelectionCommandSchema.parse(raw);
  let selection=selections.find(item=>item.id===body.selectionId);
  if(body.action==='CREATE'){
    assert(!selection);selection=ScanningSelectionSchema.parse({...selections[0],id:body.selectionId,name:body.name,kind:body.kind,
      state:'DRAFT',filters:body.filters,pauseAfterCompletion:body.pauseAfterCompletion,queuePosition:null,cellCount:0,resolvedCount:0,
      preparedCount:0,revision:1,completedAt:null});selections.push(selection);cells.set(selection.id,[]);
  }else{
    assert(selection);assert.equal(body.expectedRevision,selection.revision);
    if(body.action==='REPLACE_CELLS'){
      // Real two-request UI save must retain the created draft after a transient
      // second-request failure; retry must not create another selection.
      if(firstReplace){firstReplace=false;return {error:'fixture_transient',message:'Fixture save interrupted. Your selected cells are retained.'};}
      cells.set(selection.id,body.cells);selection.name=body.name??selection.name;selection.cellCount=body.cells.length;
      selection.filters=body.filters??selection.filters;selection.pauseAfterCompletion=body.pauseAfterCompletion??selection.pauseAfterCompletion;
    }else if(body.action==='QUEUE'){
      if(firstQueue){firstQueue=false;return {error:'fixture_queue_transient',message:'Fixture queue interrupted. The saved draft remains available.'};}
      selection.state='QUEUED';selection.queuePosition=selections.filter(item=>item.state==='QUEUED').length-1;
    }else if(body.action==='PAUSE')selection.state='PAUSED';
    else if(body.action==='RESUME')selection.state='QUEUED';
    else if(body.action==='CANCEL'){selection.state='CANCELLED';selection.queuePosition=null;}
    else throw Error('Unhandled fixture command: '+body.action);
    selection.revision++;
  }
  return ScanningSelectionMutationResponseSchema.parse({selection,queueGeneration:++generation});
}

return {currentScanningStatus,currentSelectionCells,currentScanningMutation};
}
export const {currentScanningStatus,currentSelectionCells,currentScanningMutation}=createCurrentScanningFixture();

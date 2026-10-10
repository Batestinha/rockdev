import {randomUUID} from 'node:crypto';
import type {PoolClient} from 'pg';
import type {DatabasePool} from '../src/database.js';
import {commandScanningSelection,prepareScanningSelectionBatch} from '../src/rockdev/scanning-selection-service.js';

/** Exercise current selection admission; never replace the database's gates. */
export async function selectFixtureCells(c:PoolClient,pool:DatabasePool,actor:string,cells:{x:number;y:number}[]){
  const selectionId=randomUUID();
  let value=await commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId,
    name:'Owned database fixture',kind:'FRESH',filters:{geology:false,settlements:false},pauseAfterCompletion:false});
  value=await commandScanningSelection(pool,actor,{action:'ADD_CELLS',requestId:randomUUID(),selectionId,
    expectedRevision:value.selection.revision,cells});
  value=await commandScanningSelection(pool,actor,{action:'QUEUE',requestId:randomUUID(),selectionId,
    expectedRevision:value.selection.revision});
  for(let n=0;n<Math.ceil(cells.length/64)+1;n++)await prepareScanningSelectionBatch(c);
  return value.selection;
}

// The climbing owner is a separate service. Keep its writes isolated from
// RockDev's legacy place tables and use the published owner projections.
import assert from 'node:assert/strict';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorPlacesIndex} from '@topomare/rockexplorer/climbing/editor-places';
import {ClimbingCommandBatchSchema} from '@topomare/rockexplorer/climbing/record-state';

export function qualificationClimbing(){
  const records=new Map(),receipts=new Map();
  const index=()=>new ClimbingExplorerIndex([...records.values()],new Map(),String(records.size));
  const client={
    async batch(credential,input){
      assert(credential);
      const batch=ClimbingCommandBatchSchema.parse(input);
      const previous=receipts.get(batch.mutationId);
      if(previous){
        assert.deepEqual(batch,previous.batch);
        return {...previous.receipt,replayed:true};
      }
      assert.equal(batch.commands.length,1);
      const [command]=batch.commands;
      assert.equal(command.operation,'CREATE');
      const {record}=command;
      assert(!records.has(record.id));
      records.set(record.id,{record,updatedAt:new Date().toISOString()});
      const receipt={sequence:String(records.size),records:[record],replayed:false};
      receipts.set(batch.mutationId,{batch,receipt});
      return receipt;
    },
    async editorPlace(credential,id){
      assert(credential&&records.has(id));
      return new ClimbingEditorPlacesIndex(index()).detail(id);
    },
    async explorerDetail(credential,id){
      assert(credential&&records.has(id));
      return index().item(id);
    }
  };
  return {client,owns:id=>records.has(id)};
}

import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {ropedEditorBatch} from '../src/roped-editor-batch.js';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {ClimbingCommandBatchSchema} from '@topomare/rockexplorer/climbing/record-state';
import {convertRouteGrade} from '@topomare/rockexplorer/climbing/route-grades';
describe('roped editor transactions',()=>{
 it('does not rewrite a source grade during an unchanged save',()=>{
  const original={...ropedCreationRecord('route','ROUTE','sector','Route'),revision:7,grade:{system:'French',value:'6b/6b+'},gradeConversion:convertRouteGrade({system:'YDS',value:'5.10d'})};
  expect(ropedEditorBatch([{original,record:{...original,grade:original.gradeConversion.source,gradeConversion:undefined}}],'save').commands).toEqual([]);
  const edited={...original,name:'New name'};
  expect(ropedEditorBatch([{original,record:edited}],'save').commands).toEqual([{operation:'EDIT',id:'route',edit:{expectedRevision:7,patch:{name:'New name'},reset:[]}}]);
 });
 it('creates all 100 pitches and their route in one bounded owner transaction',()=>{
  const route=ropedCreationRecord('route','ROUTE','sector','Long route');
  const pitches=Array.from({length:100},(_,i)=>ropedCreationRecord('pitch-'+i,'PITCH','route','Pitch '+(i+1)));
  route.route={...route.route!,pitchIds:pitches.map(p=>p.id),pitchSequenceComplete:true,statedPitchCount:100};
  const batch=ropedEditorBatch([route,...pitches].map(record=>({record,original:null})),randomUUID());
  expect(ClimbingCommandBatchSchema.parse(batch).commands).toHaveLength(101);
  expect(batch.commands.every(c=>c.operation==='CREATE'&&c.record.gradeConversion===undefined)).toBe(true);
 });
});

import {describe,it,expect} from 'vitest';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {RockdevOfflineFieldProblemV12Schema} from '../src/rockdev-offline-workspace-v12.js';
import {RockdevUndrawnProblemSchema} from '../src/rockdev-source-workspace.js';

const id='11111111-1111-4111-8111-111111111111';
const record=ClimbingRecordSchema.parse({id,revision:1,kind:'PROBLEM',name:'Anti social',description:'Source description',parentId:null,
 visibility:'PUBLIC',stage:'DEVELOPMENT_STARTED',generated:false,
 spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
 sources:[],media:[],establishment:[],grade:{system:'Font',value:'Proj'},sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null,
 characteristics:[{key:'LANDING',valueSchemaVersion:1,value:{stars:2}},
  ...['MORPHO','WALL_ANGLE','HOLD_TYPES','MOVEMENT_STYLE'].map(key=>({key,valueSchemaVersion:1,value:{observations:[{text:'Qualified source note',sourceId:'guide'}]}}))],
 information:{schemaVersion:1,descents:[{id:'exit',text:'Descent on the right.'}],history:[{id:'fa',kind:'FIRST_ASCENT',text:'Ana, about 1998.',dateText:'about 1998'}]}});

describe('saved climbing information',()=>{
 it('round-trips complete owner information and more than three characteristics for a drawn problem',()=>{
  const value={problemId:id,boulderId:id,photoId:id,drawingDocumentId:id,stableCode:'R001',name:record.name,
   description:record.description,gradeValue:'Proj',metadataRevision:1,lifecycleRevision:1,archiveState:'ACTIVE',record,
   characteristics:record.characteristics.map(value=>({...value,resolution:'DIRECT',sourceSubject:{kind:'PROBLEM',subjectId:id}}))};
  const saved=RockdevOfflineFieldProblemV12Schema.parse(JSON.parse(JSON.stringify(value)));
  expect(saved.characteristics).toHaveLength(5);expect(saved.record?.information).toEqual(record.information);
  const {record:_,...legacy}=value;expect(RockdevOfflineFieldProblemV12Schema.safeParse(legacy).success).toBe(true);
 });
 it('retains the same owner information for an undrawn problem and accepts older snapshots',()=>{
  const value={problemId:id,boulderId:null,containerPlaceId:null,name:record.name,description:record.description,grade:'Proj',
   revision:1,updatedAt:'2026-11-16T12:00:00Z',archived:false,record};
  expect(RockdevUndrawnProblemSchema.parse(JSON.parse(JSON.stringify(value))).record?.information).toEqual(record.information);
  const {record:_,...legacy}=value;expect(RockdevUndrawnProblemSchema.safeParse(legacy).success).toBe(true);
 });
});

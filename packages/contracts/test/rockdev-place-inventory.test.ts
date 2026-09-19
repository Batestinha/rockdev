import {describe,expect,it} from 'vitest';
import {RockdevPlaceInventoryQuerySchema,RockdevPlaceInventoryResponseSchema} from '../src/rockdev-place-inventory.js';

const uuid=(tail:string)=>`00000000-0000-4000-8000-${tail.padStart(12,'0')}`;

describe('written place inventory contract',()=>{
  it('normalizes a single query across saved places and unresolved candidates',()=>{
    expect(RockdevPlaceInventoryQuerySchema.parse({q:'  Serra   Boulder ',includeCandidates:'true'})).toMatchObject({
      q:'serra boulder',includeCandidates:true,limit:250,
    });
    expect(RockdevPlaceInventoryQuerySchema.parse({includeArchived:'false',includeCandidates:'false'}))
      .toMatchObject({includeArchived:false,includeCandidates:false});
  });
  it('represents candidate placement in the deepest containing hierarchy without changing lifecycle',()=>{
    const parent=uuid('1'),candidate=uuid('2'),object=uuid('3');
    const response=RockdevPlaceInventoryResponseSchema.parse({schemaVersion:1,contract:'topomare.rockdev.place-inventory.v1',
      entries:[{recordType:'CANDIDATE',candidateId:candidate,objectId:object,name:'Potential boulder',kind:'BOULDER',
        lifecycle:'UNREVIEWED',parentPlaceId:parent,location:{type:'Point',coordinates:[-9.1,38.4]},score:.8,
        breadcrumbs:[{placeId:parent,name:'Sector 1',kind:'SECTOR'}]}],truncated:false,nextCursor:null});
    expect(response.entries[0]).toMatchObject({recordType:'CANDIDATE',parentPlaceId:parent,lifecycle:'UNREVIEWED'});
  });
  it('accepts archived inventory records without changing the active place-detail contract',()=>{
    expect(RockdevPlaceInventoryQuerySchema.parse({lifecycle:'ARCHIVED'}).lifecycle).toBe('ARCHIVED');
    const response=RockdevPlaceInventoryResponseSchema.parse({schemaVersion:1,contract:'topomare.rockdev.place-inventory.v1',
      entries:[{recordType:'PLACE',placeId:uuid('4'),name:'Old sector',kind:'SECTOR',source:'DIRECT',
        lifecycle:'ARCHIVED',parentPlaceId:null,location:null,breadcrumbs:[]}],truncated:false,nextCursor:null});
    expect(response.entries[0]?.lifecycle).toBe('ARCHIVED');
  });
  it('carries creator and last human editor without assigning a human creator to detector candidates',()=>{
    const actor=uuid('7'),job=uuid('8');
    const response=RockdevPlaceInventoryResponseSchema.parse({schemaVersion:2,contract:'topomare.rockdev.place-inventory.v2',
      entries:[{recordType:'PLACE',placeId:uuid('4'),name:'Sector',kind:'SECTOR',source:'DIRECT',lifecycle:'POTENTIAL_UNVISITED',
        parentPlaceId:null,location:null,breadcrumbs:[],createdAt:'2026-09-18T10:00:00.000Z',createdById:actor,
        lastHumanEditAt:'2026-09-18T12:00:00.000Z',lastHumanEditorId:actor},
      {recordType:'CANDIDATE',candidateId:uuid('5'),objectId:uuid('6'),name:'Potential boulder',kind:'BOULDER',
        lifecycle:'UNREVIEWED',score:.8,parentPlaceId:null,location:{type:'Point',coordinates:[-9,38]},breadcrumbs:[],
        generatedAt:'2026-09-18T11:00:00.000Z',jobId:job,detectorSourceId:'lneg-pilot'}],truncated:false,nextCursor:null});
    expect(response.entries).toMatchObject([{createdById:actor,lastHumanEditorId:actor},{jobId:job,detectorSourceId:'lneg-pilot'}]);
  });
  it('preserves a null creator for service-published places',()=>{
    const response=RockdevPlaceInventoryResponseSchema.parse({schemaVersion:2,contract:'topomare.rockdev.place-inventory.v2',
      entries:[{recordType:'PLACE',placeId:uuid('9'),name:'Detector sector',kind:'SECTOR',source:'DETECTOR',
        lifecycle:'POTENTIAL_UNVISITED',parentPlaceId:null,location:null,breadcrumbs:[],
        createdAt:'2026-09-18T10:00:00.000Z',createdById:null,lastHumanEditAt:null,lastHumanEditorId:null}],
      truncated:false,nextCursor:null});
    expect(response.entries[0]).toMatchObject({createdById:null});
  });
});

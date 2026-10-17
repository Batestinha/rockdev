import {describe,it,expect} from 'vitest';
import {legacyPathTransport,needsPathEditorUpgrade,sharedPathTransportNeedsUpgrade,olderPathWrite} from '../src/rockdev/path-protocol.js';
describe('path transport generation',()=>{
 it('rejects older direct writes before mutation without fencing reads or retained offline receipts',()=>{
  for(const path of ['/v1/rockdev/trails','/v2/rockdev/trails/x','/v3/rockdev/access/approaches','/v4/rockdev/access/parkings/x']){
   expect(olderPathWrite('POST',path)).toBe(true);expect(olderPathWrite('PATCH',path)).toBe(true);expect(olderPathWrite('GET',path)).toBe(false);
  }
  for(const path of ['/v3/rockdev/trails','/v5/rockdev/access/approaches/x','/v13/rockdev/offline/batches'])expect(olderPathWrite('POST',path)).toBe(false);
 });
 it('requires the new editor for nullable names and reusable sections without fencing retained batch receipts',()=>{
  expect(legacyPathTransport('/v1/rockdev/trails')).toBe(true);expect(legacyPathTransport('/v2/rockdev/trails')).toBe(false);
  expect(legacyPathTransport('/v3/rockdev/places/x/access')).toBe(true);expect(legacyPathTransport('/v12/rockdev/offline/batches/x')).toBe(false);
  expect(needsPathEditorUpgrade({records:[{name:null}]})).toBe(true);
  expect(needsPathEditorUpgrade({sections:[{mode:'FREE',path:{segmentId:'retained'}}]})).toBe(true);
  expect(needsPathEditorUpgrade({name:'Existing name',sections:[{mode:'FREE',coordinates:[[0,0],[1,1]]}]})).toBe(false);
 });
 it('protects connected records from older clients while keeping retained receipt URLs readable',()=>{
  const record={parkingId:null,paths:[{sectorBindings:[]}],sections:[{mode:'FREE',topology:{nodeIds:[]}}]};
  for(const path of ['/v2/rockdev/trails','/v4/rockdev/places/x/access','/v16/rockdev/offline/workspace'])expect(sharedPathTransportNeedsUpgrade(path,record)).toBe(true);
  for(const path of ['/v3/rockdev/trails','/v5/rockdev/access/approaches','/v17/rockdev/offline/workspace','/v13/rockdev/offline/batches/x'])expect(sharedPathTransportNeedsUpgrade(path,record)).toBe(false);
 });
});

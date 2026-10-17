import {describe,it,expect} from 'vitest';
import {legacyPathTransport,needsPathEditorUpgrade} from '../src/rockdev/path-protocol.js';
describe('path transport generation',()=>{
 it('requires the new editor for nullable names and reusable sections without fencing retained batch receipts',()=>{
  expect(legacyPathTransport('/v1/rockdev/trails')).toBe(true);expect(legacyPathTransport('/v2/rockdev/trails')).toBe(false);
  expect(legacyPathTransport('/v3/rockdev/places/x/access')).toBe(true);expect(legacyPathTransport('/v12/rockdev/offline/batches/x')).toBe(false);
  expect(needsPathEditorUpgrade({records:[{name:null}]})).toBe(true);
  expect(needsPathEditorUpgrade({sections:[{mode:'FREE',path:{segmentId:'retained'}}]})).toBe(true);
  expect(needsPathEditorUpgrade({name:'Existing name',sections:[{mode:'FREE',coordinates:[[0,0],[1,1]]}]})).toBe(false);
 });
});

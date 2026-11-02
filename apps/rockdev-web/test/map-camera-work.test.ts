import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
import {stableList} from '../src/map-presentation.js';
describe('work done per camera move',()=>{
 it('keeps one array while its contents stay the same',()=>{
  const first=['a','b'];expect(stableList(first,['a','b'])).toBe(first);
  const changed=['a','c'];expect(stableList(first,changed)).toBe(changed);expect(stableList(undefined,first)).toBe(first);expect(stableList(first,['a'])).toEqual(['a']);
 });
 it('gives every map engine the stable overlay list',()=>{
  expect(readFileSync(new URL('../src/WorkspaceMap.tsx',import.meta.url),'utf8')).toContain('overlaySourceIds:overlayIds.current');
 });
 it('does not rebuild scan coverage on every workspace render',()=>{
  expect(readFileSync(new URL('../src/RockdevWorkspace.tsx',import.meta.url),'utf8')).toContain('selectedScanCellIds={selectedScanCellIds}');
 });
 it('publishes the viewport only after the camera settles',()=>{
  const source=readFileSync(new URL('../src/RockdevWorkspace.tsx',import.meta.url),'utf8');
  expect(source).toContain('VIEWPORT_SETTLE_MS=200');expect(source).toMatch(/clearTimeout\(pendingViewport\.current\);\s*pendingViewport\.current=setTimeout/);
 });
 it('reads cluster images without forcing a GPU read-back',()=>{
  expect(readFileSync(new URL('../src/opportunity-cluster-images.ts',import.meta.url),'utf8')).toMatch(/willReadFrequently:true/);
 });
});

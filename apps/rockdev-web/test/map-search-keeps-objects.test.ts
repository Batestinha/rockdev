import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
const workspace=readFileSync(new URL('../src/RockdevWorkspace.tsx',import.meta.url),'utf8');
describe('searching leaves the map alone',()=>{
 it('does not narrow the place feed by the search text',()=>{
  const call=workspace.slice(workspace.indexOf('loadMapNodeViewport({'),workspace.indexOf('characteristicFilters},controller.signal'));
  expect(call).not.toMatch(/\bq\b/);
 });
 it('does not filter candidates or hierarchy places by the search text',()=>{
  const candidates=workspace.slice(workspace.indexOf('const visibleDetectorCandidates='),workspace.indexOf('const discoveryOpportunities='));
  expect(candidates).not.toMatch(/\bquery\b/);
  const feed=workspace.slice(workspace.indexOf('const filteredPlaces='),workspace.indexOf('const contextPlaces='));
  expect(feed).not.toMatch(/\bquery\b/);
  const hierarchy=workspace.slice(workspace.indexOf('const mapHierarchyPlaces='),workspace.indexOf('remoteMatchedIds'));
  expect(hierarchy).not.toMatch(/\bquery\b/);
 });
});

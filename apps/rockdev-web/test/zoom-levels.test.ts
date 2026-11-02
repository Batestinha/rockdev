import {readFileSync} from 'node:fs';
import {describe,expect,it} from 'vitest';
import {MAP_PLACE_EXPANSION_ZOOMS as serverZooms} from '@topomare/rockdev-contracts';
import {MAP_PLACE_EXPANSION_ZOOMS as mapZooms} from '@topomare/rockexplorer/map/hierarchy';
const source=(file:string)=>readFileSync(new URL('../src/'+file,import.meta.url),'utf8');
describe('Rockdev map zoom levels',()=>{
 it('keeps the API thresholds equal to the maps',()=>expect(serverZooms).toEqual(mapZooms));
 it.each(['osm-overlay-features.ts','OsmLayerControls.tsx','trail-map.ts'])('%s reads its object zooms from the shared table',file=>{
  expect(source(file).match(/\bzoom\s*(>=|<)\s*\d+/g)).toBeNull();
 });
 it.each(['GooglePlaceMap.tsx','CesiumPlaceMap.tsx'])('%s opens sectors with the shared fit',file=>{
  expect(source(file)).toContain('sectorOpeningViewport(');
  expect(source(file)).toMatch(/onViewportChange\?\.\(sectorOpeningViewport\(view|onViewportChange\?\.\(sectorOpeningViewport\(osmViewport/);
 });
});

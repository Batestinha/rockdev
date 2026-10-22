export * from '@topomare/rockexplorer/map/outdoor-map-style';
import {outdoorSources} from './outdoor-sources.js';
import {inspectOsmLabels} from './osm-label-capability.js';
import type {RockdevMapCatalog} from '@topomare/rockdev-contracts';
import type {Map as MapLibreMap} from 'maplibre-gl';
export async function inspectOutdoorLabels(map:MapLibreMap,catalog:RockdevMapCatalog,refresh:()=>void){
  await Promise.all(outdoorSources(catalog).map(source=>inspectOsmLabels(source)));
  if(map.getStyle())refresh();
}

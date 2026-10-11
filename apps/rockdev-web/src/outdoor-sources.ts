import type {OutdoorVectorSourceV1,RockdevMapCatalog} from '@topomare/rockdev-contracts';
import type {FilterSpecification} from 'maplibre-gl';

export function outdoorSources(catalog:RockdevMapCatalog|undefined):OutdoorVectorSourceV1[]{
  return catalog?.sources.filter((source):source is OutdoorVectorSourceV1=>'outdoorContract' in source)??[];
}

/** Preserve fallback until the replacement starts, and outside its coverage.
 * `!within` is insufficient: a merged line crossing the boundary is not wholly
 * within it, so that filter redraws the entire road network inside the archive.
 * Distance also handles polygon features, unlike within. Boundary-crossing
 * context features belong to the detail source, with no duplicate fragments.
 */
export function outsideOutdoorFilter(catalog:RockdevMapCatalog,filter?:unknown,minimumZoom=0):FilterSpecification|undefined {
  const sources=outdoorSources(catalog);if(!sources.length)return filter as FilterSpecification|undefined;
  return ['all',...(filter?[filter]:[]),...sources.map(source=>['any',
    ['<',['zoom'],Math.max(source.minimumZoom??0,minimumZoom)],['>',['distance',source.coverage],0]])] as FilterSpecification;
}

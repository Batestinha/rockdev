import type {OutdoorVectorSourceV1,RockdevMapCatalog} from '@topomare/rockdev-contracts';
import type {FilterSpecification} from 'maplibre-gl';

export function outdoorSources(catalog:RockdevMapCatalog|undefined):OutdoorVectorSourceV1[]{
  return catalog?.sources.filter((source):source is OutdoorVectorSourceV1=>'outdoorContract' in source)??[];
}

/** Preserve context and fallback outside the detail archive's declared coverage. */
export function outsideOutdoorFilter(catalog:RockdevMapCatalog,filter?:unknown):FilterSpecification|undefined {
  const sources=outdoorSources(catalog);if(!sources.length)return filter as FilterSpecification|undefined;
  return ['all',...(filter?[filter]:[]),...sources.map(source=>['!', ['within',source.coverage]])] as FilterSpecification;
}

import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';

/** Where the map frames a record the owner places (2.8.2), by the rule RockDB uses: its extent, else its geometry. None for an
 * archived record, nor for a climb: a climb has no geometry of its own, so the workspace frames its rock instead. */
export function ownerFrameGeometry(item:Pick<ClimbingExplorerItem,'kind'|'lifecycle'|'extent'|'geometry'>|null|undefined):GeoJSON.Geometry|undefined{
  if(!item||item.lifecycle==='ARCHIVED'||['PROBLEM','ROUTE','PITCH'].includes(item.kind))return undefined;
  return (item.extent??item.geometry??undefined) as GeoJSON.Geometry|undefined;
}

import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import {fieldVerification} from '@topomare/rockexplorer';

/** Records the workspace frames from the owner's geometry: those Rockdev's place hierarchy does not hold (a parking, an
 * approach). Boulders, cliffs and containers keep the hierarchy's framing (a container opens fitted to its outline, a cliff to
 * its footprint, as in RockDB): an owner geometry arriving first would take the camera with a leaf's zoom (11-21 check:
 * Mastodonte 16 instead of 15.25, Placa Central 16 instead of 18). A climb frames its rock (see ownerFrameGeometry). */
export const OWNER_FRAMED_KINDS:ReadonlySet<string>=new Set(['PARKING','APPROACH']);

/** Where the map frames a record the owner places (2.8.2), by the rule RockDB uses: its extent, else its geometry. None for an
 * archived record, nor for a climb: a climb has no geometry of its own, so the workspace frames its rock instead. */
export function ownerFrameGeometry(item:Pick<ClimbingExplorerItem,'kind'|'lifecycle'|'extent'|'geometry'>|null|undefined):GeoJSON.Geometry|undefined{
  if(!item||item.lifecycle==='ARCHIVED'||['PROBLEM','ROUTE','PITCH'].includes(item.kind))return undefined;
  return (item.extent??item.geometry??undefined) as GeoJSON.Geometry|undefined;
}

/** The map marker of a selected parking (e7, 11-21: as RockDB marks it, even when no live sector's access lists it). Online it
 * stands where the owner's explorer item places it; offline, at the saved record's point. None for an archived parking. */
export function selectedParkingMarker(view:RecordViewV2,item?:Pick<ClimbingExplorerItem,'kind'|'lifecycle'|'extent'|'geometry'>){
  const record=view.record;if(record.kind!=='PARKING')return undefined;
  const point=item?ownerFrameGeometry(item):record.stage==='ARCHIVED'?undefined:record.spatial.point??undefined;
  if(point?.type!=='Point')return undefined;
  return {parkingId:record.id,name:record.name,estimated:Boolean(record.parkingEstimate),obsolete:Boolean(record.obsolete),
    unverifiedName:Boolean(fieldVerification(record,'name')),coordinate:point.coordinates as [number,number]};
}

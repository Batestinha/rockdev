import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import type {RecordViewV2} from '@topomare/rockexplorer/climbing/record-view';
import {fieldVerification} from '@topomare/rockexplorer';
import {placeOpeningFields} from '@topomare/rockexplorer/climbing/editor-places';
import {placeSelection} from '@topomare/rockexplorer/map/selection-camera';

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

const CONTAINERS:ReadonlySet<string>=new Set(['REGION','AREA','SECTOR','SEARCH_AREA']);
type FrameItem=Pick<ClimbingExplorerItem,'id'|'kind'|'name'|'parentId'|'lifecycle'|'extent'|'geometry'|'details'>;
export type AncestorFrame={geometry:GeoJSON.Geometry}|{node:NonNullable<ReturnType<typeof placeSelection>>};
/** How one ancestor frames a record nothing places (core 2.9.0 "Por localizar"; e7 for the user, 2026-11-21: the nearest
 * LOCATED ancestor's real extent, never world zoom, never a pin), as RockDB's ancestorFrames does:
 * - a rock by its geometry, exactly as a climb's rock since 2.8.2;
 * - a container by its own opening rule (core placeSelection): its outline, its opening box, or a point that is not a sketch.
 * A SKETCH, withheld or missing point never counts as located. None: the next ancestor up is tried. */
export function ancestorFrame(item:FrameItem|null|undefined):AncestorFrame|undefined{
  if(!item||item.lifecycle==='ARCHIVED')return undefined;
  if(item.kind==='BOULDER'||item.kind==='CLIFF'){const geometry=ownerFrameGeometry(item);return geometry?{geometry}:undefined;}
  if(!CONTAINERS.has(item.kind))return undefined;
  const details=item.details??{},opening=placeOpeningFields(details);
  const point=item.geometry?.type==='Point'&&details.sketch!==true?{coordinates:item.geometry.coordinates as [number,number]}:null;
  const footprint=item.extent&&(item.extent.type==='Polygon'||item.extent.type==='MultiPolygon')?item.extent:null;
  if(!footprint&&!opening.openingBounds&&!point)return undefined;
  const node=placeSelection({placeId:item.id,parentPlaceId:item.parentId,name:item.name,kind:item.kind,location:point,labelPoint:point,footprint,...opening} as never);
  return node?{node}:undefined;
}
/** Whether the owner places a non-climb record by itself (its outline, point or opening box), so the hierarchy frames it. */
export function ownerPlacesItself(item:FrameItem|null|undefined){
  return Boolean(item&&item.lifecycle!=='ARCHIVED'&&(ownerFrameGeometry(item)||placeOpeningFields(item.details??{}).openingBounds));
}

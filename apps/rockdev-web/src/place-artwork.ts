import {markerDisplaySize as sharedMarkerDisplaySize} from '@topomare/rockexplorer/map/place-artwork';
export * from '@topomare/rockexplorer/map/place-artwork';
/** Rockdev draws its map markers larger than the shared size. A local export wins over the star export. */
export const ROCKDEV_MARKER_SCALE=1.2;
export const markerDisplaySize=(zoom:number,selected=false)=>Math.round(sharedMarkerDisplaySize(zoom,selected)*ROCKDEV_MARKER_SCALE);
import type {SearchAreaProspect} from '@topomare/rockdev-contracts';
/** The application retains the domain fields beyond the shared presentation. */
export const placeProspect=(place:object):SearchAreaProspect|undefined=>(place as {prospect?:SearchAreaProspect}).prospect;

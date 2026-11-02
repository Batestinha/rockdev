import {clipLineAtArrival,lineMetres} from '@topomare/rockexplorer/map/approach-clip';
import type {ApproachCoordinate,ApproachPathRecordV3} from '@topomare/rockdev-contracts';

/** Where this path first reaches the sector (the server re-binds against the current sector border). */
export function sectorArrival(path:ApproachPathRecordV3,sectorId:string):ApproachCoordinate|undefined{
  const binding=path.sectorBindings?.find(value=>value.sectorId===sectorId&&value.status==='BOUND');
  return binding?.coordinate;
}

/** The path as presented for one sector: the authored geometry stops at the sector border. Paths without
 * a bound arrival (legacy, or needing review) are presented whole. */
export function sectorPresentedPath(path:ApproachPathRecordV3,sectorId:string):ApproachPathRecordV3{
  const arrival=sectorArrival(path,sectorId);if(!arrival)return path;
  const clipped=clipLineAtArrival(path.coordinates,arrival);if(!clipped.reached)return path;
  const distanceMetres=lineMetres(clipped.coordinates);
  return distanceMetres>0?{...path,coordinates:clipped.coordinates,distanceMetres}:path;
}

/** Clip one segment of a sector's path. Returns undefined once the arrival lies in an earlier segment, so
 * later segments are not drawn; connector ranges are trimmed to the kept vertices. */
export function clipSegmentAtArrival(coordinates:readonly ApproachCoordinate[],ranges:readonly [number,number][],arrival:ApproachCoordinate|undefined){
  if(!arrival)return {coordinates:[...coordinates],ranges:[...ranges],reached:false};
  const clipped=clipLineAtArrival(coordinates,arrival);
  if(!clipped.reached)return {coordinates:[...coordinates],ranges:[...ranges],reached:false};
  const kept=ranges.flatMap(([from,to]):[number,number][]=>from>=clipped.lastVertex?[]:[[from,Math.min(to,clipped.lastVertex)]]);
  return {coordinates:clipped.coordinates,ranges:kept,reached:true};
}

import {approachSectorArrival,clipLineAtArrival,lineMetres,type SectorPolygon} from '@topomare/rockexplorer/map/approach-clip';
import {presentApproachSections} from '@topomare/rockexplorer/climbing/access-presentation';
import type {ApproachCoordinate,ApproachPathRecordV3,ApproachRecordV3,ApproachSection} from '@topomare/rockdev-contracts';

/** One owner algorithm supplies both complete geometry and ranges indexed into that geometry. */
export function approachPathPresentation(approach:Pick<ApproachRecordV3,'segments'>,path:ApproachPathRecordV3){
  const parts:ApproachSection[][]=[];
  for(const id of path.segmentIds){const segment=approach.segments.find(value=>value.segmentId===id&&!value.retiredAt);
    if(!segment)return undefined;parts.push(segment.sections);
  }
  return presentApproachSections(parts,path.terminal);
}

/** Retain shared-part selection by slicing the resolved line at existing segment boundaries.
 * No point is removed or moved; terminal cuts and connector indexing belong to the shared resolver. */
export function approachOverlayPieces(approach:Pick<ApproachRecordV3,'segments'>,path:ApproachPathRecordV3){
  const presented=approachPathPresentation(approach,path);if(!presented)return [];
  const {coordinates,connectorRanges}=presented,boundaries=new Set<string>();
  for(const id of path.segmentIds){const segment=approach.segments.find(value=>value.segmentId===id&&!value.retiredAt)!;
    const first=segment.sections[0]?.coordinates[0],last=segment.sections.at(-1)?.coordinates.at(-1);
    if(first)boundaries.add(first.join(','));if(last)boundaries.add(last.join(','));
  }
  for(const join of path.terminal?.adoptedJoins??[])boundaries.add(join.at.join(','));
  const cuts=[0,...coordinates.flatMap((point,index)=>index>0&&index<coordinates.length-1&&boundaries.has(point.join(','))?[index]:[]),coordinates.length-1];
  return cuts.slice(1).map((to,index)=>{const from=cuts[index]!;
    return {coordinates:coordinates.slice(from,to+1),connectorRanges:connectorRanges.flatMap(([a,b]):[number,number][]=>{
      const left=Math.max(from,a),right=Math.min(to,b);return right>left?[[left-from,right-from]]:[];
    })};
  });
}

export const approachOverlaySignature=(line:{coordinates:ApproachCoordinate[];connectorRanges:[number,number][]})=>JSON.stringify([line.coordinates,line.connectorRanges]);

/** The sector outline the map draws (the owner's current outline), when known. */
export type SectorOutline=SectorPolygon|null|undefined;

/** Where this path first reaches the sector by its stored binding (bound against the outline at save time). */
export function sectorArrival(path:ApproachPathRecordV3,sectorId:string):ApproachCoordinate|undefined{
  const binding=path.sectorBindings?.find(value=>value.sectorId===sectorId&&value.status==='BOUND');
  return binding?.coordinate;
}

/** How a walk ends for its sector when the owner has stored no ending for it: at its first crossing of the outline
 * the map draws, or at its authored end. No connector is drawn (user: "no dashed connector"); the owner's stored
 * ending (path.terminal, path.presentedCoordinates) takes over wherever it exists. */
export function sectorEnding(walk:readonly ApproachCoordinate[],outline:SectorOutline,fallback?:ApproachCoordinate):{arrival?:ApproachCoordinate}{
  if(!outline)return fallback?{arrival:fallback}:{};
  const crossing=approachSectorArrival(outline,walk);
  return crossing?{arrival:crossing.coordinate}:{};
}

/** Cards, exports and maps resolve the same stored sections. Legacy snapshots without sections retain every
 * vertex and may use their stored arrival binding; no presentation heuristic removes a mapped bend. */
export function sectorPresentedPath(path:ApproachPathRecordV3,sectorId:string,outline?:SectorOutline,approach?:Pick<ApproachRecordV3,'segments'>):ApproachPathRecordV3|undefined{
  const resolved=approach?approachPathPresentation(approach,path):undefined;
  if(approach&&!resolved)return undefined;
  const stored=resolved?.coordinates??path.presentedCoordinates;
  if(stored&&stored.length>=2){const distanceMetres=lineMetres(stored),coordinates=stored.map(([x,y])=>[x,y] as [number,number]);
    return distanceMetres>0?{...path,coordinates,...(resolved?{presentedCoordinates:coordinates}:{}),distanceMetres}:resolved?undefined:path;}
  const walk=path.coordinates.map(([x,y])=>[x,y] as [number,number]);
  const ending=sectorEnding(walk,outline,sectorArrival(path,sectorId));
  let coordinates:[number,number][]=walk;
  if(ending.arrival){const clipped=clipLineAtArrival(walk,ending.arrival);if(clipped.reached)coordinates=clipped.coordinates;}
  if(coordinates.length<2)return path;
  const distanceMetres=lineMetres(coordinates);
  return distanceMetres>0?{...path,coordinates,distanceMetres}:path;
}

/** The generated segment that finishes this path on its sector's outline, when the owner made one. */
export function generatedEnd(path:ApproachPathRecordV3,segments:readonly {segmentId:string;generated?:boolean|undefined}[]):string|undefined{
  const id=path.terminal?.extensionId;
  return id&&path.segmentIds.at(-1)===id&&segments.some(segment=>segment.segmentId===id&&segment.generated)?id:undefined;
}

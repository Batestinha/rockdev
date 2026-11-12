import {editFootprintRing,footprintParts,footprintRing} from '@topomare/rockexplorer/climbing/boundary-edit';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';

export type RopedMapKind='CLIFF'|'ROUTE';
type Spatial=ClimbingRecord['spatial'];
type Coordinate=[number,number];
export type RopedPositionInput={kind:RopedMapKind;point:Coordinate|null;uncertaintyMetres:number|null;
  method:'MANUAL'|'GPS';observedAt:string|null;outline:readonly Coordinate[];base:Spatial['footprint']};

/** The outline of a cliff that the editor changes: its first ring. Other sections and holes are kept as stored. */
export function editableOutline(footprint:Spatial['footprint']):Coordinate[]{return footprintRing(footprint,0,0) as Coordinate[];}
export function outlineSections(footprint:Spatial['footprint']){return footprintParts(footprint).flat().length;}

/** The point and optional outline the person placed, as the record's spatial evidence. A route is a point (its
 * start); a cliff may add the outline of its face. The precision follows the stated radius, as a boulder's does. */
export function ropedPlaceSpatial(input:RopedPositionInput):Spatial{
  if(!input.point)throw new Error('Place the position on the map or enter its coordinates');
  if(input.kind==='ROUTE'&&input.outline.length)throw new Error('A route is placed by its start point only');
  if(input.outline.length&&input.outline.length<3)throw new Error('Add at least three outline vertices, or clear the outline');
  if(input.uncertaintyMetres!==null&&!(Number.isFinite(input.uncertaintyMetres)&&input.uncertaintyMetres>=0))throw new Error('Enter a valid position uncertainty');
  const footprint=input.outline.length?editFootprintRing(input.base,input.outline.map(p=>[...p] as Coordinate),0,0):null;
  return {point:{type:'Point',coordinates:[input.point[0],input.point[1]]},footprint,horizontalUncertaintyMetres:input.uncertaintyMetres,
    precision:input.uncertaintyMetres===null?'UNKNOWN':input.uncertaintyMetres<=10?'PRECISE':'APPROXIMATE',evidenceIds:[],
    measurement:{method:input.method,observedAt:input.observedAt}};
}

/** Saved spatial evidence is rewritten only when the placed position or outline differs. */
export function ropedSpatialChanged(before:Spatial,after:Spatial){
  const shape=(s:Spatial)=>canonicalValue({point:s.point,footprint:s.footprint,horizontalUncertaintyMetres:s.horizontalUncertaintyMetres});
  return shape(before)!==shape(after);
}

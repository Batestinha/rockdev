import {accessLineFeatures} from '@topomare/rockexplorer/map/access-presentation';
import {approachMetres,type ApproachCoordinate} from '@topomare/rockdev-contracts';

export type AccessLinePiece={coordinates:ApproachCoordinate[];connector:boolean};
export type AccessLineGeometry={coordinates:ApproachCoordinate[];connectorRanges?:[number,number][]};
export const GOOGLE_ACCESS_CAPABILITY_REASON='This approach view is too detailed to draw accurately in Google 3D. Continue in 2D or choose Cesium to preserve every path section.';
const GOOGLE_CONNECTOR_RANGES=128,GOOGLE_CONNECTOR_FRAGMENTS=256,GOOGLE_OVERLAY_ELEMENTS=4096,GOOGLE_OVERLAY_VERTICES=262_144;

/** All renderers use the shared range validation and the same inclusive vertex boundaries. */
export function accessLinePieces(line:AccessLineGeometry):AccessLinePiece[]{
  return accessLineFeatures({id:'geometry',name:'',...line}).flatMap(feature=>feature.geometry.type==='LineString'?
    [{coordinates:feature.geometry.coordinates as ApproachCoordinate[],connector:feature.properties?.connector===true}]:[]);
}

/** Google 3D has no native dash property. Interpolate visible dashes only along a connector's own edges.
 * Canonical geometry remains intact for selection/export; fragments share the route action.
 * Gaps have no Google SDK hit target. Followed portions are never resampled.
 * https://developers.google.com/maps/documentation/javascript/reference/3d-map-draw */
export function connectorDashFragments(coordinates:readonly ApproachCoordinate[],maximum=256):ApproachCoordinate[][]{
  if(!Number.isInteger(maximum)||maximum<1||maximum>256)throw Error('Invalid connector fragment budget');
  const distances=[0];
  for(let i=1;i<coordinates.length;i++)distances.push(distances.at(-1)!+approachMetres(coordinates[i-1]!,coordinates[i]!));
  const total=distances.at(-1)!;if(!Number.isFinite(total)||total<=0)return [];
  const period=Math.max(5,total/maximum),visible=period/3;
  const locate=(distance:number)=>{let low=0,high=distances.length-1;
    while(low<high){const middle=Math.ceil((low+high)/2);if(distances[middle]!<=distance)low=middle;else high=middle-1;}
    const a=coordinates[low]!;if(low===coordinates.length-1||distances[low]===distance)return {index:low,point:[...a] as ApproachCoordinate};
    const b=coordinates[low+1]!,fraction=(distance-distances[low]!)/(distances[low+1]!-distances[low]!);
    return {index:low,point:[a[0]+fraction*(b[0]-a[0]),a[1]+fraction*(b[1]-a[1])] as ApproachCoordinate};
  };
  const result:ApproachCoordinate[][]=[];
  for(let dash=0;dash<maximum&&dash*period<total;dash++){
    const from=dash*period,to=Math.min(from+visible,total),a=locate(from),b=locate(to),points=[a.point];
    for(let i=a.index+1;i<=b.index;i++)if(distances[i]!>from&&distances[i]!<to)points.push([...coordinates[i]!] as ApproachCoordinate);
    points.push(b.point);result.push(points);
  }
  return result;
}

function googleAccessPlan(line:AccessLineGeometry){
  if(line.coordinates.length>65_536||(line.connectorRanges?.length??0)>GOOGLE_CONNECTOR_RANGES)throw Error(GOOGLE_ACCESS_CAPABILITY_REASON);
  const pieces=accessLinePieces(line),connectors=pieces.filter(piece=>piece.connector);
  const lengths=connectors.map(piece=>piece.coordinates.slice(1).reduce((sum,point,i)=>sum+approachMetres(piece.coordinates[i]!,point),0));
  let remaining=GOOGLE_CONNECTOR_FRAGMENTS,remainingLength=lengths.reduce((sum,length)=>sum+length,0),index=0;
  return pieces.map(piece=>{
    if(!piece.connector)return {piece,maximum:0,length:0,elements:1};
    const length=lengths[index]!,reserved=connectors.length-++index;
    const count=Math.max(1,Math.min(remaining-reserved,remainingLength>0?Math.floor(remaining*length/remainingLength):1));
    remaining-=count;remainingLength-=length;
    return {piece,maximum:count,length,elements:length>0?Math.min(count,Math.ceil(length/Math.max(5,length/count))):0};
  });
}

/** These are application rendering budgets, not Google SDK limits. Ordinary approaches retain Google 3D;
 * an unusually complex view uses the existing 2D capability fallback instead of changing connector meaning. */
export function googleAccessOverlaySupported(lines:readonly AccessLineGeometry[],parkings=0){
  let elements=parkings,vertices=0;if(elements>GOOGLE_OVERLAY_ELEMENTS)return false;
  for(const line of lines){
    vertices+=line.coordinates.length;if(vertices>GOOGLE_OVERLAY_VERTICES)return false;
    if(line.coordinates.length>65_536||(line.connectorRanges?.length??0)>GOOGLE_CONNECTOR_RANGES)return false;
    // One label marker and its PinElement accompany each saved line.
    elements+=2+googleAccessPlan(line).reduce((sum,part)=>sum+part.elements,0);
    if(elements>GOOGLE_OVERLAY_ELEMENTS)return false;
  }
  return true;
}

/** At most 256 connector fragments plus 129 followed pieces for an admitted Google line. */
export function googleAccessLinePieces(line:AccessLineGeometry):AccessLinePiece[]{
  return googleAccessPlan(line).flatMap(({piece,maximum})=>piece.connector?
    connectorDashFragments(piece.coordinates,maximum).map(coordinates=>({coordinates,connector:true})):[piece]);
}

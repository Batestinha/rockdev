import {DEFAULT_CONTAINER_BOUNDARY_COLORS,type ContainerBoundaryColors} from '@topomare/rockdev-contracts';
/** Boundary colours are independent of lifecycle badges and editing geometry. */
export const CONTAINER_BOUNDARY_CASING='#172B36';
export function containerFootprintStyle(kind:string,active:boolean,colors:ContainerBoundaryColors=DEFAULT_CONTAINER_BOUNDARY_COLORS){
  const level=kind==='REGION'?0:kind==='AREA'?1:kind==='SECTOR'?2:0;
  return {color:colors[kind as keyof ContainerBoundaryColors]??'#FACC15',
    opacity:active?.12:.035,width:active?3:1.5,casing:CONTAINER_BOUNDARY_CASING,casingWidth:1,
    order:level*10+(active?2:0)};
}
export function orderedContainerFootprints<T extends {place:{kind:string};active:boolean}>(items:readonly T[]):T[]{
  return [...items].sort((a,b)=>containerFootprintStyle(a.place.kind,a.active).order-containerFootprintStyle(b.place.kind,b.active).order);
}
export function mapHitHighlightColor(hit:{kind:string;objectType:string}|undefined,colors:ContainerBoundaryColors=DEFAULT_CONTAINER_BOUNDARY_COLORS):string {
  return hit?.kind==='PLACE'?containerFootprintStyle(hit.objectType,true,colors).color:'#FACC15';
}

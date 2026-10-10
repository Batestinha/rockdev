/** Boundary colours are independent of lifecycle badges and editing geometry. */
export const CONTAINER_BOUNDARY_COLORS={REGION:'#A855F7',AREA:'#22D3EE',SECTOR:'#F4511E'} as const;
export const CONTAINER_BOUNDARY_CASING='#172B36';
export function containerFootprintStyle(kind:string,active:boolean){
  const level=kind==='REGION'?0:kind==='AREA'?1:kind==='SECTOR'?2:0;
  return {color:CONTAINER_BOUNDARY_COLORS[kind as keyof typeof CONTAINER_BOUNDARY_COLORS]??'#FACC15',
    opacity:active?.12:.035,width:active?3:1.5,casing:CONTAINER_BOUNDARY_CASING,casingWidth:1,
    order:level*10+(active?2:0)};
}
export function orderedContainerFootprints<T extends {place:{kind:string};active:boolean}>(items:readonly T[]):T[]{
  return [...items].sort((a,b)=>containerFootprintStyle(a.place.kind,a.active).order-containerFootprintStyle(b.place.kind,b.active).order);
}
export function mapHitHighlightColor(hit:{kind:string;objectType:string}|undefined):string {
  return hit?.kind==='PLACE'?containerFootprintStyle(hit.objectType,true).color:'#FACC15';
}

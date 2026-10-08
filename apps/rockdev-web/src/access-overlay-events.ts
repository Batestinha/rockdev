import type {Map as MapLibreMap,MapMouseEvent} from 'maplibre-gl';

type OverlayMap=Pick<MapLibreMap,'getLayer'|'on'|'off'>;
type Handlers={click:(event:MapMouseEvent)=>void;enter:()=>void;leave:()=>void};

export function attachAccessOverlayEvents(map:OverlayMap,{click,enter,leave}:Handlers):()=>void{
  const layer='rockdev-access-paths';
  if(!map.getLayer(layer))return()=>{};
  map.on('click',layer,click);map.on('mouseenter',layer,enter);map.on('mouseleave',layer,leave);
  let attached=true;
  return()=>{
    if(!attached)return;attached=false;
    // The owning map effect can remove the renderer before this effect cleans
    // up. Unsubscribe from the captured registrations, never from live style
    // state: getLayer() is invalid after MapLibre has destroyed its style.
    map.off('click',layer,click);map.off('mouseenter',layer,enter);map.off('mouseleave',layer,leave);
  };
}

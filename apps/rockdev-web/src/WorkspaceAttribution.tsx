import {useLayoutEffect,useRef} from 'react';
import {MapAttribution} from './MapAttribution.js';

/** One footer, shared by both renderers. Its actual height reserves legend
 * space, including wrapped credits and mobile bottom-sheet detents. */
export function WorkspaceAttribution({cesium,attributions,onContainer}:{cesium:boolean;
  attributions:{text:string;url:string}[];onContainer:(element:HTMLDivElement|null)=>void}){
  const footer=useRef<HTMLDivElement>(null);
  useLayoutEffect(()=>{
    const element=footer.current,frame=element?.parentElement;if(!element||!frame)return;
    const measure=()=>{frame.style.setProperty('--map-credit-height',`${Math.ceil(element.getBoundingClientRect().height)}px`);};
    const resize=new ResizeObserver(measure);resize.observe(element);measure();
    return()=>{resize.disconnect();frame.style.removeProperty('--map-credit-height');};
  },[]);
  return <div ref={footer} className="map-edge-attribution map-unified-attribution" aria-label="Map data credits">
    <div ref={onContainer} hidden={!cesium} className="cesium-map-credits"/>
    {!cesium&&<MapAttribution attributions={attributions}/>}
  </div>;
}

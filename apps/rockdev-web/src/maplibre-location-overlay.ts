import {Marker,type Map,type GeoJSONSource} from 'maplibre-gl';
import type {MapLocationSource,LocationFix} from './map-location-service.js';
import {locationArtwork,locationCircle,headingTarget} from './map-location-artwork.js';
export function attachMapLibreLocation(map:Map,source:MapLocationSource){
  const artwork=locationArtwork(map.getContainer().ownerDocument);
  // The artwork's inline position:relative (needed by Google's marker) would override .maplibregl-marker's
  // position:absolute and put the dot in page flow, offset by every marker added before it.
  artwork.root.style.removeProperty('position');
  const marker=new Marker({element:artwork.root,anchor:'center',pitchAlignment:'viewport',rotationAlignment:'viewport'}).setLngLat([0,0]).addTo(map);
  const id='rockdev-location-accuracy';let lastFix:LocationFix|undefined;
  const empty:GeoJSON.FeatureCollection={type:'FeatureCollection',features:[]};
  if(!map.getSource(id))map.addSource(id,{type:'geojson',data:empty});
  if(!map.getLayer(id))map.addLayer({id,type:'fill',source:id,paint:{'fill-color':'#1677ff','fill-opacity':.12,'fill-outline-color':'#1677ff'}});
  const update=()=>{
    const snapshot=source.getSnapshot(),fix=snapshot.fix;let heading:number|undefined;
    if(fix!==lastFix){lastFix=fix;if(fix)marker.setLngLat(fix.coordinate);
      (map.getSource(id) as GeoJSONSource|undefined)?.setData(fix?{type:'Feature',properties:{},geometry:locationCircle(fix)}:empty);}
    if(fix&&snapshot.heading!==undefined){const a=map.project(fix.coordinate),b=map.project(headingTarget(fix,snapshot.heading));heading=Math.atan2(b.x-a.x,a.y-b.y)*180/Math.PI;}
    artwork.paint(snapshot,heading);
  };
  const unsubscribe=source.subscribe(update);map.on('move',update);update();
  return()=>{unsubscribe();map.off('move',update);marker.remove();
    // The owning map effect may already have removed its style on unmount.
    if(map.getStyle()){if(map.getLayer(id))map.removeLayer(id);if(map.getSource(id))map.removeSource(id);}
  };
}

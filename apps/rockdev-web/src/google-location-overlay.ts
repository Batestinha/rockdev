import type {GoogleMaps3DLibrary,GoogleMapElement} from './google-maps-loader.js';
import type {MapLocationSource,LocationFix} from './map-location-service.js';
import {locationArtwork,locationCircle,googleLocationHeading} from './map-location-artwork.js';
import {createGoogleCoveragePolygon} from './google-coverage-polygons.js';
export function attachGoogleLocation(map:GoogleMapElement,sdk:GoogleMaps3DLibrary,source:MapLocationSource){
  const artwork=locationArtwork(map.ownerDocument),marker=new sdk.MarkerElement({position:{lat:0,lng:0},altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,anchorLeft:'-50%',anchorTop:'-50%'});
  marker.style.pointerEvents='none';marker.style.zIndex='1002';marker.append(artwork.root);map.append(marker);
  let lastFix:LocationFix|undefined,halo:ReturnType<typeof createGoogleCoveragePolygon>|undefined;
  const update=()=>{
    const snapshot=source.getSnapshot(),fix=snapshot.fix;
    marker.style.display=fix?'':'none';
    if(fix!==lastFix){lastFix=fix;halo?.element.remove();halo=undefined;
      if(fix){marker.position={lng:fix.coordinate[0],lat:fix.coordinate[1]};halo=createGoogleCoveragePolygon(sdk,locationCircle(fix).coordinates,
        {fillColor:'#1677ff20',strokeColor:'#1677ff66',strokeWidth:1,zIndex:1001,interactive:false});map.append(halo.element);}}
    artwork.paint(snapshot,fix&&snapshot.heading!==undefined?googleLocationHeading(fix,snapshot.heading,map):undefined);
  };
  const events=['gmp-centerchange','gmp-headingchange','gmp-tiltchange','gmp-rangechange'];for(const event of events)map.addEventListener(event,update);
  const unsubscribe=source.subscribe(update);update();
  return()=>{unsubscribe();for(const event of events)map.removeEventListener(event,update);halo?.element.remove();marker.remove();};
}

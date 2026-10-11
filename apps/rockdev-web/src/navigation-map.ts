import type {Map,GeoJSONSource} from 'maplibre-gl';
import type {NavigationState} from './navigation-controller.js';
export function applyNavigationMap(map:Map,state:NavigationState){
  const id='rockdev-navigation',features:GeoJSON.Feature[]=[];
  if(state.route)features.push({type:'Feature',properties:{kind:'route'},geometry:{type:'LineString',coordinates:state.route.geometry.map(point=>[point.lng,point.lat])}});
  if(state.position)features.push({type:'Feature',properties:{kind:'position'},geometry:{type:'Point',coordinates:state.position}});
  const data:GeoJSON.FeatureCollection={type:'FeatureCollection',features};
  if(!map.getSource(id)){
    map.addSource(id,{type:'geojson',data});
    const before=['rockdev-selected-footprint-fill','rockdev-place-halo','rockdev-places'].find(layer=>map.getLayer(layer));
    map.addLayer({id:id+'-casing',type:'line',source:id,filter:['==',['get','kind'],'route'],paint:{'line-color':'#fffdf7','line-width':8}},before);
    map.addLayer({id:id+'-route',type:'line',source:id,filter:['==',['get','kind'],'route'],paint:{'line-color':'#be258a','line-width':5,'line-opacity':.85}},before);
    map.addLayer({id:id+'-position',type:'circle',source:id,filter:['==',['get','kind'],'position'],paint:{'circle-color':'#be258a','circle-radius':7,'circle-stroke-color':'white','circle-stroke-width':3}},before);
  }else (map.getSource(id) as GeoJSONSource).setData(data);
}

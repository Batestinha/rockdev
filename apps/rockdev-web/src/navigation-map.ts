import type {Map,GeoJSONSource} from 'maplibre-gl';
import type {NavigationState} from './navigation-controller.js';
const metresPerPixelAtZero=(latitude:number)=>40075016.686/512*Math.cos(Math.min(85,Math.abs(latitude))*Math.PI/180);
export function followNavigationMap(map:Map,state:NavigationState){
  if(!state.follow||!state.position)return;
  const accuracy=state.horizontalAccuracy??0,container=map.getContainer();
  const radiusPixels=Math.max(48,Math.min(container.clientWidth,container.clientHeight)*.3);
  // A coarse fix must remain visibly approximate, even after a precise fix had
  // zoomed in. Fit its uncertainty instead of presenting street-level certainty.
  const zoom=accuracy>50?Math.max(0,Math.min(16,Math.log2(metresPerPixelAtZero(state.position[1])*radiusPixels/accuracy))):Math.max(map.getZoom(),16);
  map.easeTo({center:state.position,zoom,duration:300});
}
export function applyNavigationMap(map:Map,state:NavigationState){
  const id='rockdev-navigation',features:GeoJSON.Feature[]=[];
  if(state.route)features.push({type:'Feature',properties:{kind:'route'},geometry:{type:'LineString',coordinates:state.route.geometry.map(point=>[point.lng,point.lat])}});
  if(state.position)features.push({type:'Feature',properties:{kind:'position',
    accuracyPixelsAtZero:(state.horizontalAccuracy??0)/metresPerPixelAtZero(state.position[1]),stale:state.locationStatus==='WAITING'},
    geometry:{type:'Point',coordinates:state.position}});
  const data:GeoJSON.FeatureCollection={type:'FeatureCollection',features};
  if(!map.getSource(id)){
    map.addSource(id,{type:'geojson',data});
    const before=['rockdev-selected-footprint-fill','rockdev-place-halo','rockdev-places'].find(layer=>map.getLayer(layer));
    map.addLayer({id:id+'-accuracy',type:'circle',source:id,filter:['==',['get','kind'],'position'],paint:{
      'circle-radius':['interpolate',['exponential',2],['zoom'],0,['get','accuracyPixelsAtZero'],22,['*',['get','accuracyPixelsAtZero'],2**22]],
      'circle-color':'#1677ff','circle-opacity':.12,'circle-stroke-color':'#1677ff','circle-stroke-width':1}},before);
    map.addLayer({id:id+'-casing',type:'line',source:id,filter:['==',['get','kind'],'route'],paint:{'line-color':'#fffdf7','line-width':8}},before);
    map.addLayer({id:id+'-route',type:'line',source:id,filter:['==',['get','kind'],'route'],paint:{'line-color':'#be258a','line-width':5,'line-opacity':.85}},before);
    map.addLayer({id:id+'-position',type:'circle',source:id,filter:['==',['get','kind'],'position'],paint:{
      'circle-color':['case',['get','stale'],'#687c91','#1677ff'],'circle-radius':7,'circle-stroke-color':'white','circle-stroke-width':3}});
  }else (map.getSource(id) as GeoJSONSource).setData(data);
}

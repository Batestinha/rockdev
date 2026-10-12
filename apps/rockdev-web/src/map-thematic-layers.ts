import type {Map as MapLibreMap,GeoJSONSource} from 'maplibre-gl';
import type {ThematicFeature} from './thematic-features.js';
export function updateThematicLayers(map:MapLibreMap,features:readonly ThematicFeature[]){
  const id='rockdev-thematic',data:GeoJSON.FeatureCollection={type:'FeatureCollection',features:features.flatMap(f=>{
    const properties={label:f.label??'',color:f.color,opacity:f.opacity,highlight:f.highlight,separateOutline:f.outline!==undefined};
    const items:GeoJSON.Feature[]=[{type:'Feature',id:f.key,geometry:f.geometry,properties}];
    if(f.outline?.length)items.push({type:'Feature',id:f.key+':outline',geometry:{type:'MultiLineString',coordinates:f.outline},properties});
    return items;
  })};
  if(!map.getSource(id))map.addSource(id,{type:'geojson',data});else (map.getSource(id) as GeoJSONSource).setData(data);
  const before=map.getStyle().layers.find(l=>!l.id.startsWith('rockdev-raster-')&&!l.id.startsWith(id)&&
    (l.id.startsWith('rockdev-overlay:')||l.id.startsWith('rockdev-place')||l.id.startsWith('rockdev-detector')||
      l.id.includes('annotation')||l.type==='symbol'))?.id;
  if(!map.getLayer(id+'-fill'))map.addLayer({id:id+'-fill',type:'fill',source:id,filter:['==',['geometry-type'],'Polygon'],
    paint:{'fill-color':['get','color'],'fill-opacity':['get','opacity']}},before);
  if(!map.getLayer(id+'-line'))map.addLayer({id:id+'-line',type:'line',source:id,filter:['all',['==',['get','highlight'],false],
    ['any',['==',['geometry-type'],'LineString'],['all',['==',['geometry-type'],'Polygon'],['==',['get','separateOutline'],false]]]],
    paint:{'line-color':['get','color'],'line-width':1.5,'line-opacity':.85}},before);
  if(!map.getLayer(id+'-points'))map.addLayer({id:id+'-points',type:'circle',source:id,filter:['==',['geometry-type'],'Point'],
    paint:{'circle-color':['get','color'],'circle-radius':5,'circle-stroke-color':'#ffffff','circle-stroke-width':1}},before);
  if(!map.getLayer(id+'-labels'))map.addLayer({id:id+'-labels',type:'symbol',source:id,filter:['all',['==',['geometry-type'],'Point'],['!=',['get','label'],'']],layout:{'text-field':['get','label'],'text-size':12,'text-allow-overlap':true,'text-offset':[0,-1.2]},paint:{'text-color':'#ffffff','text-halo-color':'#881337','text-halo-width':2}});
  if(!map.getLayer(id+'-highlight'))map.addLayer({id:id+'-highlight',type:'line',source:id,filter:['==',['get','highlight'],true],
    paint:{'line-color':['get','color'],'line-width':3}});

}

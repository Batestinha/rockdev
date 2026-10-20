import type {Map as MapLibreMap,GeoJSONSource} from 'maplibre-gl';
import {rockPatternPixels,rockPatternId} from './rock-type-pattern.js';
import type {ThematicFeature} from './thematic-features.js';
import {OUTDOOR_VISIBILITY,OUTDOOR_WAY_COLORS} from '@topomare/rockdev-contracts';
import {mapWayWidth} from './map-way-paint.js';
import {MAP_FONT} from './map-annotations.js';
const patterns=new WeakMap<MapLibreMap,Set<string>>();
export function updateThematicLayers(map:MapLibreMap,features:readonly ThematicFeature[]){
  const owned=patterns.get(map)??new Set<string>(),needed=new Set<string>();
  for(const f of features)if(f.mixed&&f.rockTypeIds?.length){const key=rockPatternId(f.rockTypeIds);needed.add(key);if(!map.hasImage(key))map.addImage(key,rockPatternPixels(f.rockTypeIds));owned.add(key);}
  for(const key of owned)if(!needed.has(key)){if(map.hasImage(key))map.removeImage(key);owned.delete(key);}patterns.set(map,owned);
  const id='rockdev-thematic',data:GeoJSON.FeatureCollection={type:'FeatureCollection',features:features.flatMap(f=>{
    const properties={interactiveRoute:!!(f.authorityRoute||f.authoredTrail),authoredTrail:f.authoredTrail?JSON.stringify(f.authoredTrail):'',authorityRoute:f.authorityRoute?JSON.stringify(f.authorityRoute):'',lineWidth:f.lineWidth??1.5,label:f.label??'',color:f.color,opacity:f.opacity,highlight:f.highlight,separateOutline:f.outline!==undefined,mixed:!!f.mixed,pattern:f.mixed&&f.rockTypeIds?.length?rockPatternId(f.rockTypeIds):'',stack:f.stack??10};
    const items:GeoJSON.Feature[]=[{type:'Feature',id:f.key,geometry:f.geometry,properties}];
    if(f.outline?.length)items.push({type:'Feature',id:f.key+':outline',geometry:{type:'MultiLineString',coordinates:f.outline},properties});
    return items;
  })};
  if(!map.getSource(id))map.addSource(id,{type:'geojson',data});else (map.getSource(id) as GeoJSONSource).setData(data);
  const before=map.getStyle().layers.find(l=>!l.id.startsWith('rockdev-raster-')&&!l.id.startsWith(id)&&
    (l.id.startsWith('rockdev-outdoor:')&&l.type==='line'||l.id.startsWith('rockdev-overlay:')||l.id.startsWith('rockdev-place')||l.id.startsWith('rockdev-detector')||
      l.id.includes('annotation')||l.type==='symbol'))?.id;
  if(!map.getLayer(id+'-fill'))map.addLayer({id:id+'-fill',type:'fill',source:id,filter:['all',['==',['geometry-type'],'Polygon'],['==',['get','mixed'],false]],layout:{'fill-sort-key':['get','stack']},
    paint:{'fill-color':['get','color'],'fill-opacity':['get','opacity']}},before);
  if(!map.getLayer(id+'-mixed'))map.addLayer({id:id+'-mixed',type:'fill',source:id,filter:['all',['==',['geometry-type'],'Polygon'],['==',['get','mixed'],true]],
    paint:{'fill-pattern':['get','pattern'],'fill-opacity':['get','opacity']}},id+'-fill');
  if(!map.getLayer(id+'-line'))map.addLayer({id:id+'-line',type:'line',source:id,filter:['all',['==',['get','highlight'],false],
    ['==',['get','interactiveRoute'],false],
    ['any',['==',['geometry-type'],'LineString'],['all',['==',['geometry-type'],'Polygon'],['==',['get','separateOutline'],false]]]],
    layout:{'line-sort-key':['get','stack']},paint:{'line-color':['get','color'],'line-width':['get','lineWidth'],'line-opacity':['case',['==',['get','interactiveRoute'],true],['get','opacity'],.85]}},before);
  const routeFilter:import('maplibre-gl').ExpressionSpecification=['all',['==',['geometry-type'],'LineString'],['==',['get','interactiveRoute'],true]];
  if(!map.getLayer(id+'-route-casing'))map.addLayer({id:id+'-route-casing',type:'line',source:id,filter:routeFilter,
    paint:{'line-color':OUTDOOR_WAY_COLORS.unknown,'line-width':mapWayWidth(['literal','path'],true),'line-opacity':['get','opacity']}},before);
  if(!map.getLayer(id+'-route-line'))map.addLayer({id:id+'-route-line',type:'line',source:id,filter:routeFilter,
    paint:{'line-color':['get','color'],'line-width':mapWayWidth(['literal','path']),'line-opacity':['get','opacity'],'line-dasharray':[...OUTDOOR_VISIBILITY.unknown]}},before);
  if(!map.getLayer(id+'-points'))map.addLayer({id:id+'-points',type:'circle',source:id,filter:['==',['geometry-type'],'Point'],
    paint:{'circle-color':['get','color'],'circle-radius':5,'circle-stroke-color':'#ffffff','circle-stroke-width':1}},before);
  if(!map.getLayer(id+'-labels'))map.addLayer({id:id+'-labels',type:'symbol',source:id,filter:['all',['==',['geometry-type'],'Point'],['!=',['get','label'],'']],layout:{'text-field':['get','label'],'text-size':12,'text-font':[MAP_FONT],'text-allow-overlap':true,'text-offset':[0,-1.2]},paint:{'text-color':'#ffffff','text-halo-color':'#881337','text-halo-width':2}});
  if(!map.getLayer(id+'-route-labels'))map.addLayer({id:id+'-route-labels',type:'symbol',source:id,minzoom:12,
    filter:['all',['==',['geometry-type'],'LineString'],['==',['get','interactiveRoute'],true],['!=',['get','label'],'']],
    layout:{'symbol-placement':'line','text-field':['get','label'],'text-size':12,'text-font':[MAP_FONT]},paint:{'text-color':'#0f766e','text-halo-color':'#ffffff','text-halo-width':2}});
  if(!map.getLayer(id+'-highlight'))map.addLayer({id:id+'-highlight',type:'line',source:id,filter:['==',['get','highlight'],true],
    paint:{'line-color':['get','color'],'line-width':3}});

}

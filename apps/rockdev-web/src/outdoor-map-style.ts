import {OUTDOOR_DIFFICULTIES,OUTDOOR_WAY_COLORS,OUTDOOR_LAND_COLORS,OUTDOOR_VISIBILITY,OUTDOOR_PICTOGRAMS,OUTDOOR_CATEGORY_COLORS,OUTDOOR_PAVED_SURFACES,OUTDOOR_UNPAVED_SURFACES,
  ROCKDEV_POI_CATEGORIES,outdoorPoiCategoryExpression,outdoorWayZoomExpression,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import type {LayerSpecification,Map as MapLibreMap} from 'maplibre-gl';
import type {MapAnnotationPreferences} from './map-annotations.js';
import {MAP_FONT,poiCategoryFilter} from './map-annotations.js';
import {outdoorSources} from './outdoor-sources.js';
export {outdoorSources} from './outdoor-sources.js';
export function outdoorMapLayers(catalog:RockdevMapCatalog,preferences:MapAnnotationPreferences,trails:boolean,topographic:boolean):LayerSpecification[]{
  const layers:Record<string,unknown>[]=[];
  for(const source of outdoorSources(catalog)){
    const name=`rockdev-map-${source.sourceId}`,prefix=`rockdev-outdoor:${source.sourceId}:`;
    const layer=(id:string,type:string,sourceLayer:string,paint:unknown,layout:unknown={},filter?:unknown,minzoom=10)=>{
      layers.push({id:prefix+id,type,source:name,'source-layer':sourceLayer,minzoom,paint,layout,...(filter?{filter}:{})});};
    const visible=(enabled:boolean)=>({visibility:enabled?'visible':'none'});
    const polygon=['==',['geometry-type'],'Polygon'],line=['==',['geometry-type'],'LineString'],point=['==',['geometry-type'],'Point'];
    const labels={'text-field':['coalesce',['get','name'],['get','name:pt'],''],'text-font':[MAP_FONT],'text-size':11,'text-max-width':8};
    const labelPaint={'text-color':'#303b32','text-halo-color':'#fffdf4','text-halo-width':1.4};
    const landKind=['coalesce',['get','natural'],['get','landuse'],''];
    const landPolygon=['all',polygon,['any',['has','landuse'],['==',['get','leisure'],'park'],
      ['in',['get','natural'],['literal',[...Object.keys(OUTDOOR_LAND_COLORS),'shingle','beach','fell','glacier']]]]];
    const seasonal=['any',['==',['get','intermittent'],'yes'],['all',['has','seasonal'],['!=',['get','seasonal'],'no']]];
    layer('landcover','fill','landcover',{'fill-color':['match',landKind,...Object.entries(OUTDOOR_LAND_COLORS).flat(),'#e6e6d0'],'fill-opacity':.75},visible(true),landPolygon,7);
    for(const [id,kinds] of [['forest',['wood','forest']],['rock',['bare_rock']],['scree',['scree','shingle']],['wetland',['wetland']]] as const)
      layer('texture-'+id,'fill','landcover',{'fill-pattern':'rockdev-texture-'+id,'fill-opacity':.32},visible(topographic),['all',polygon,['in',landKind,['literal',kinds]]],13);
    layer('water','fill','water',{'fill-color':'#a9d2dd','fill-opacity':.85},{},polygon,7);
    layer('seasonal-water','line','water',{'line-color':'#519db5','line-width':1,'line-dasharray':[3,3]},{},['all',polygon,seasonal],12);
    layer('waterways','line','water',{'line-color':'#519db5','line-width':['interpolate',['linear'],['zoom'],8,.5,16,1.7],
      'line-dasharray':['case',seasonal,['literal',[3,3]],['literal',[1,0]]]},{},line,9);
    layer('boundaries','line','boundaries',{'line-color':['case',['==',['get','boundary'],'protected_area'],'#7a9470','#9b849b'],'line-width':1,'line-dasharray':[5,3]},{},line,8);
    layer('buildings','fill','buildings',{'fill-color':'#d5c5b8','fill-outline-color':'#ac9b8e'},{},polygon,13);
    layer('infrastructure','line','infrastructure',{'line-color':'#77746c','line-width':1.2,'line-dasharray':[5,2]},{},line,12);
    layer('natural-lines','line','natural',{'line-color':'#8d8273','line-width':1.5,'line-dasharray':[4,1]},{},line,12);
    layer('barriers','line','barriers',{'line-color':'#817b73','line-width':1,'line-dasharray':[2,2]},{},line,15);
    layer('gates','symbol','barriers',{}, {'icon-image':'rockdev-outdoor-OTHER-gate','icon-size':.7},point,15);
    for(const kind of ['roads','trails']){
      const enabled=kind==='roads'?Boolean(preferences.roadsEnabled):trails;
      const way=['all',line,['>=',['zoom'],outdoorWayZoomExpression()]];
      const scale=['match',['get','highway'],['motorway','trunk','primary'],1.6,['secondary','tertiary'],1.4,'track',1.2,1];
      const width=['interpolate',['linear'],['zoom'],8,['*',.6,scale],14,['*',2.5,scale],18,['*',5,scale]];
      const restricted=['any',...['access','foot'].map(key=>['in',['coalesce',['get',key],''],['literal',['private','no']]])];
      layer(kind+'-surface','line',kind,{'line-color':['case',restricted,OUTDOOR_WAY_COLORS.restricted,['in',['get','surface'],['literal',OUTDOOR_PAVED_SURFACES]],OUTDOOR_WAY_COLORS.paved,['in',['get','surface'],['literal',OUTDOOR_UNPAVED_SURFACES]],OUTDOOR_WAY_COLORS.unpaved,OUTDOOR_WAY_COLORS.unknown],
        'line-width':['interpolate',['linear'],['zoom'],8,['+',['*',.6,scale],.4],14,['+',['*',2.5,scale],1.4],18,['+',['*',5,scale],1.8]],'line-dasharray':['match',['get','tracktype'],'grade1',['literal',[1,0]],'grade2',['literal',[8,1]],'grade3',['literal',[5,1]],'grade4',['literal',[3,2]],'grade5',['literal',[1,2]],['literal',[1,0]]]},visible(enabled),way,kind==='roads'?6:10);
      layer(kind,'line',kind,{'line-color':['match',['get','sac_scale'],...OUTDOOR_DIFFICULTIES.flatMap(item=>[item.tag,item.color]),kind==='trails'?'#826a50':'#f8f3e4'],
        'line-width':width,'line-dasharray':kind==='roads'?[1,0]:['match',['get','trail_visibility'],['excellent','good'],['literal',OUTDOOR_VISIBILITY.clear],['intermediate','bad','horrible','no'],['literal',OUTDOOR_VISIBILITY.faint],['literal',OUTDOOR_VISIBILITY.unknown]]},visible(enabled),way,kind==='roads'?6:10);
      layer(kind+'-labels','symbol',kind,labelPaint,{...labels,...visible(enabled&&preferences.namesEnabled),'symbol-placement':'line'},['all',line,['has','name']],14);
    }
    layer('pois','symbol','pois',labelPaint,{...labels,...visible(preferences.poisEnabled),'text-field':preferences.namesEnabled?labels['text-field']:'','text-offset':[0,1.3],
      'icon-image':['concat','rockdev-outdoor-',outdoorPoiCategoryExpression(),'-',['case',['==',outdoorPoiCategoryExpression(),'FOOD'],'food',['coalesce',['get','icon'],'landmark']]],'icon-size':.75,'symbol-sort-key':['coalesce',['get','rank'],50]},['all',poiCategoryFilter(preferences.poiCategories),['<=',['coalesce',['get','min_zoom'],12],['zoom']]],10);
  }
  return layers as unknown as LayerSpecification[];
}
export function applyOutdoorMap(map:MapLibreMap,catalog:RockdevMapCatalog|undefined,preferences:MapAnnotationPreferences,trails:boolean,topographic:boolean){
  if(!catalog)return;
  for(const layer of outdoorMapLayers(catalog,preferences,trails,topographic)){
    if(!map.getLayer(layer.id))continue;
    map.setLayoutProperty(layer.id,'visibility',layer.layout?.visibility??'visible');
    if(layer.type==='symbol'&&layer.layout?.['text-field']!==undefined)map.setLayoutProperty(layer.id,'text-field',layer.layout['text-field']);
    if('filter' in layer)map.setFilter(layer.id,layer.filter);
  }
}
export function installOutdoorImages(map:Pick<MapLibreMap,'hasImage'|'addImage'>){
  for(const category of ROCKDEV_POI_CATEGORIES)for(const [icon,path] of Object.entries(OUTDOOR_PICTOGRAMS)){
    const id='rockdev-outdoor-'+category+'-'+icon;if(map.hasImage(id))continue;
    const canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;const context=canvas.getContext('2d');if(!context)continue;
    context.fillStyle='#fffdf7';context.beginPath();context.roundRect(1,1,30,30,6);context.fill();
    context.strokeStyle=OUTDOOR_CATEGORY_COLORS[category];context.lineWidth=1.8;context.stroke();context.translate(2,2);context.stroke(new Path2D(path));
    map.addImage(id,context.getImageData(0,0,32,32),{pixelRatio:1});
  }
  for(const kind of ['forest','rock','scree','wetland']){
    const id='rockdev-texture-'+kind;if(map.hasImage(id))continue;
    const canvas=document.createElement('canvas');canvas.width=32;canvas.height=32;const context=canvas.getContext('2d');if(!context)continue;
    context.strokeStyle=kind==='forest'?'#617a50':kind==='wetland'?'#5f9692':'#8b8071';context.lineWidth=.8;
    for(const [x,y] of [[5,7],[21,23]]){context.beginPath();if(kind==='forest'){context.moveTo(x!-3,y!+3);context.lineTo(x!,y!-3);context.lineTo(x!+3,y!+3);}
      else if(kind==='wetland'){context.moveTo(x!-4,y!);context.lineTo(x!+4,y!);context.moveTo(x!,y!);context.lineTo(x!,y!-4);}
      else {context.moveTo(x!-2,y!);context.lineTo(x!+2,y!-2);context.lineTo(x!+3,y!+2);if(kind==='scree')context.closePath();}context.stroke();}
    map.addImage(id,context.getImageData(0,0,32,32));
  }
}

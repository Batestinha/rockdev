import {osmLabelCanvas,osmMakiSvg} from './osm-label-rendering.js';
import {osmLabelText,osmLabelStyle} from '@topomare/rockdev-contracts';
import {outdoorWayFacts,OUTDOOR_LINE_HALO,OUTDOOR_WATER} from '@topomare/rockexplorer/map/vocabulary';
import {lineDashFragments} from '@topomare/rockexplorer/map/line-dashes';
import type {OsmSceneFeature} from './osm-overlay-features.js';
import type {GoogleMaps3DLibrary} from './google-maps-loader.js';
import {buildingMapFacts,type BuildingMapFacts} from './map-annotations.js';
import {createGoogleCoveragePolygon} from './google-coverage-polygons.js';
import {osmRoadStyle,OSM_ROAD_CASING} from './osm-roads.js';
import {osmWaterStyle} from './osm-water.js';

/** Keep native geometry dashes legible as the camera changes scale. Quantized
 * zoom/latitude retain the same elements during small viewport adjustments. */
export function googleDashUnitMetres(view:{zoom:number;north:number;south:number}|undefined):number {
  if(!view)return 3;
  const latitude=Math.round((view.north+view.south)/2),zoom=Math.round(view.zoom*4)/4;
  return Math.max(.1,3*156543.03392*Math.cos(latitude*Math.PI/180)/2**zoom);
}

/** Same retained Rockdev/OSM data as MapLibre and Cesium, not Google Places.
 * No provider terrain measurements or additional billable APIs are involved. */
function createGooglePointElement(sdk:GoogleMaps3DLibrary,feature:OsmSceneFeature,options:{
  names:boolean;onTrail:(properties:Record<string,unknown>)=>void;onBuilding:(facts:BuildingMapFacts)=>void;
  onHit?:(event:Event)=>void;
}):HTMLElement|undefined {
  const p=feature.properties,g=feature.geometry,name=osmLabelText(p);
  if(feature.kind==='BUILDING'&&g.type==='Polygon'){
    const polygon=createGoogleCoveragePolygon(sdk,g.coordinates,{fillColor:'#c9c6be33',strokeColor:'#c9c6be',strokeWidth:1});
    // A fallback without picking is not silently presented as feature parity.
    if(!polygon.interactive)throw Error('Interactive OSM building polygons are unavailable');
    polygon.element.setAttribute('aria-label',`OSM building: ${name||'Building'}`);
    polygon.element.addEventListener('gmp-click',event=>{event.stopPropagation();if(options.onHit)options.onHit(event);else options.onBuilding(buildingMapFacts(p));});return polygon.element;
  }
  const point=g.type==='Point'?g.coordinates:g.type==='LineString'?g.coordinates[Math.floor(g.coordinates.length/2)]:undefined;
  if(!point)return;
  const poi=feature.kind==='POI',text=options.names?name:'';
  if(name&&!options.names)return;
  const canvas=text?osmLabelCanvas(p):undefined,svg=!text&&poi?osmMakiSvg(p):undefined;
  if(!canvas&&!svg)return;
  const element=new sdk.Marker3DInteractiveElement({position:{lng:point[0],lat:point[1]},
    altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,
    collisionBehavior:'OPTIONAL_AND_HIDES_LOWER_PRIORITY',sizePreserved:true,drawsWhenOccluded:true,
    zIndex:1000-Number(p.priority??osmLabelStyle(p).priority)});
  const template=document.createElement('template'),image=document.createElement('img');
  image.src=canvas?canvas.toDataURL('image/png'):'data:image/svg+xml;charset=utf-8,'+encodeURIComponent(svg!);
  image.width=canvas?canvas.width/2:20;image.height=canvas?canvas.height/2:20;image.alt=text;
  template.content.append(image);element.append(template);
  if(options.onHit)element.addEventListener('gmp-click',event=>{event.stopPropagation();options.onHit?.(event);});
  element.setAttribute('aria-label',`OSM ${poi?'point of interest':'label'}: ${name||String(p.kind??'')}`);return element;
}

/** Each dash is a native, clamped line. All fragments preserve one inspection identity. */
export function createGoogleOsmElements(sdk:GoogleMaps3DLibrary,feature:OsmSceneFeature,options:Parameters<typeof createGooglePointElement>[2],maximumFragments=48,dashUnitMetres=3):HTMLElement[]{
  const p=feature.properties,g=feature.geometry;
  if(g.type!=='LineString'||!['WATER','ROAD','TRAIL'].includes(feature.kind)){
    const element=createGooglePointElement(sdk,feature,options);return element?[element]:[];
  }
  const water=feature.kind==='WATER',trail=feature.kind==='TRAIL';
  const style=water?osmWaterStyle(p):p.highway||trail?outdoorWayFacts(p):osmRoadStyle(p);
  const dash=water?('seasonal' in style&&style.seasonal?OUTDOOR_WATER.seasonalDash:[1,0]):trail&&'dash' in style?style.dash:[1,0];
  const pieces=lineDashFragments(g.coordinates,dash,dashUnitMetres,maximumFragments),elements:HTMLElement[]=[];
  const Constructor=!water&&(options.onHit||trail)?sdk.Polyline3DInteractiveElement:(sdk.Polyline3DElement??sdk.Polyline3DInteractiveElement);
  const label=`OSM ${water?'watercourse':trail?'viaFerrata' in style&&style.viaFerrata?'via ferrata':'trail':'road'}: ${osmLabelText(p)||String(p.highway??p.trailClass??p.ref??'')}`;
  const add=(coordinates:number[][],stroke:string,width:number,zIndex:number,edge?:string)=>{
    const element=new Constructor({path:coordinates.map(c=>({lng:c[0],lat:c[1]})),
      altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,strokeColor:stroke,strokeWidth:width,zIndex,
      ...(edge?{outerColor:edge,outerWidth:.25}:{})});
    element.setAttribute('aria-label',label);
    if(!water)element.addEventListener('gmp-click',event=>{event.stopPropagation();if(options.onHit)options.onHit(event);else if(trail)options.onTrail(p);});
    elements.push(element);
  };
  if(trail){
    for(const part of pieces){
      add(part,OUTDOOR_LINE_HALO,style.width*1.9,20);
      add(part,'casing' in style?style.casing:OSM_ROAD_CASING,style.width*1.5,21);
      add(part,style.color,style.width,22);
    }
    if('viaFerrata' in style&&style.viaFerrata)add(g.coordinates,style.color,1,23);
  }else if(water){for(const part of pieces)add(part,style.color,style.width,5);}
  else{
    const casing='casing' in style?style.casing:OSM_ROAD_CASING,surface='surfaceDash' in style?style.surfaceDash:[1,2];
    for(const part of lineDashFragments(g.coordinates,surface,dashUnitMetres,maximumFragments))add(part,casing,style.width+3,10);
    add(g.coordinates,style.color,style.width,11);
  }
  return elements;
}

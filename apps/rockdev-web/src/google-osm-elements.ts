import {osmLabelCanvas,osmMakiSvg} from './osm-label-rendering.js';
import {outdoorWayFacts,osmLabelText,osmLabelStyle} from '@topomare/rockdev-contracts';
import type {OsmSceneFeature} from './osm-overlay-features.js';
import type {GoogleMaps3DLibrary} from './google-maps-loader.js';
import {buildingMapFacts,type BuildingMapFacts} from './map-annotations.js';
import {createGoogleCoveragePolygon} from './google-coverage-polygons.js';
import {osmRoadStyle,OSM_ROAD_CASING} from './osm-roads.js';
import {osmWaterStyle} from './osm-water.js';

/** Same retained Rockdev/OSM data as MapLibre and Cesium, not Google Places.
 * No provider terrain measurements or additional billable APIs are involved. */
export function createGoogleOsmElement(sdk:GoogleMaps3DLibrary,feature:OsmSceneFeature,options:{
  names:boolean;onTrail:(properties:Record<string,unknown>)=>void;onBuilding:(facts:BuildingMapFacts)=>void;
  onHit?:(event:Event)=>void;
}):HTMLElement|undefined {
  const p=feature.properties,g=feature.geometry,name=osmLabelText(p);
  if(feature.kind==='WATER'){
    if(g.type!=='LineString')return;
    const style=osmWaterStyle(p);
    return new (sdk.Polyline3DElement??sdk.Polyline3DInteractiveElement)({path:g.coordinates.map(c=>({lng:c[0],lat:c[1]})),
      altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,strokeColor:style.seasonal?style.color+'99':style.color,strokeWidth:style.width,zIndex:5}) as unknown as HTMLElement;
  }
  if(feature.kind==='ROAD'&&g.type==='LineString'){
    const style=p.highway?outdoorWayFacts(p):osmRoadStyle(p);
    const element=new (options.onHit?sdk.Polyline3DInteractiveElement:(sdk.Polyline3DElement??sdk.Polyline3DInteractiveElement))({path:g.coordinates.map(c=>({lng:c[0],lat:c[1]})),
      altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,strokeColor:style.color,strokeWidth:style.width,
      outerColor:'casing' in style?style.casing:OSM_ROAD_CASING,outerWidth:Math.min(.5,1/style.width),zIndex:10});
    if(options.onHit)element.addEventListener('gmp-click',event=>{event.stopPropagation();options.onHit?.(event);});
    element.setAttribute('aria-label',`OSM road: ${name||String(p.ref??'Road')}`);return element;
  }
  if(feature.kind==='TRAIL'&&g.type==='LineString'){
    const trail={...outdoorWayFacts(p),label:String(p.highway??p.trailClass??'Path')};
    const element=new sdk.Polyline3DInteractiveElement({path:g.coordinates.map(c=>({lng:c[0],lat:c[1]})),
      altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,strokeColor:trail.color,strokeWidth:trail.width,
      outerColor:trail.casing,outerWidth:0.4,zIndex:10});
    element.setAttribute('aria-label',`OSM ${trail.viaFerrata?'via ferrata':'trail'}: ${name||trail.label}`);
    element.addEventListener('gmp-click',event=>{event.stopPropagation();if(options.onHit)options.onHit(event);else options.onTrail(p);});return element;
  }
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

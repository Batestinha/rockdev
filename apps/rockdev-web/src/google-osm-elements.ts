import type {OsmSceneFeature} from './osm-overlay-features.js';
import type {GoogleMaps3DLibrary} from './google-maps-loader.js';
import {buildingMapFacts,poiCategory,type BuildingMapFacts} from './map-annotations.js';
import {trailPresentation,RESTRICTED_TRAIL_CASING} from './presentation-registry.js';
import {createGoogleCoveragePolygon} from './google-coverage-polygons.js';
import {osmRoadStyle,OSM_ROAD_CASING} from './osm-roads.js';

/** Same retained Rockdev/OSM data as MapLibre and Cesium, not Google Places.
 * No provider terrain measurements or additional billable APIs are involved. */
export function createGoogleOsmElement(sdk:GoogleMaps3DLibrary,feature:OsmSceneFeature,options:{
  names:boolean;onTrail:(properties:Record<string,unknown>)=>void;onBuilding:(facts:BuildingMapFacts)=>void;
  onHit?:(event:Event)=>void;
}):HTMLElement|undefined {
  const p=feature.properties,g=feature.geometry,name=String(p.name??p['name:pt']??p.kind??'');
  if(feature.kind==='ROAD'&&g.type==='LineString'){
    const style=osmRoadStyle(p);
    const element=new (options.onHit?sdk.Polyline3DInteractiveElement:(sdk.Polyline3DElement??sdk.Polyline3DInteractiveElement))({path:g.coordinates.map(c=>({lng:c[0],lat:c[1]})),
      altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,strokeColor:style.color,strokeWidth:style.width,
      outerColor:OSM_ROAD_CASING,outerWidth:Math.min(.5,1/style.width),zIndex:0});
    if(options.onHit)element.addEventListener('gmp-click',event=>{event.stopPropagation();options.onHit?.(event);});
    element.setAttribute('aria-label',`OSM road: ${name||String(p.ref??'Road')}`);return element;
  }
  if(feature.kind==='TRAIL'&&g.type==='LineString'){
    const trail=trailPresentation[String(p.trailClass) as keyof typeof trailPresentation]??trailPresentation.PATH;
    const element=new sdk.Polyline3DInteractiveElement({path:g.coordinates.map(c=>({lng:c[0],lat:c[1]})),
      altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,strokeColor:trail.color,strokeWidth:3,
      outerColor:['PRIVATE','PROHIBITED'].includes(String(p.accessClass))?RESTRICTED_TRAIL_CASING:'#402c16',outerWidth:0.4,zIndex:0});
    element.setAttribute('aria-label',`OSM trail: ${name||trail.label}`);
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
  const poi=feature.kind==='POI',glyph={OUTDOORS:'◇',TRANSPORT:'↔',FACILITIES:'i',FOOD:'☕',STAY:'⌂',OTHER:'·'}[poiCategory(String(p.kind??''))];
  const element=new sdk.Marker3DInteractiveElement({position:{lng:point[0],lat:point[1]},
    altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,label:options.names?name:'',
    collisionBehavior:'OPTIONAL_AND_HIDES_LOWER_PRIORITY',sizePreserved:true,drawsWhenOccluded:true,zIndex:0});
  element.append(new sdk.PinElement({background:'#fffdf7',borderColor:'#4a6674',glyphColor:'#27434d',glyphText:poi?glyph:'·',scale:poi?.5:.3}));
  if(poi&&options.onHit)element.addEventListener('gmp-click',event=>{event.stopPropagation();options.onHit?.(event);});
  element.setAttribute('aria-label',`OSM ${poi?'point of interest':'label'}: ${name}`);return element;
}

import {describe,it,expect,vi} from 'vitest';
import {createGoogleOsmElement} from '../src/google-osm-elements.js';
import type {GoogleMaps3DLibrary} from '../src/google-maps-loader.js';
import type {OsmSceneFeature} from '../src/osm-overlay-features.js';
class Element extends EventTarget {
  options:Record<string,unknown>;children:unknown[]=[];attributes:Record<string,string>={};path:unknown;innerPaths:unknown;
  constructor(options:Record<string,unknown>={}){super();this.options=options;}
  append(...children:unknown[]){this.children.push(...children);}
  setAttribute(name:string,value:string){this.attributes[name]=value;}
}
const sdk={AltitudeMode:{CLAMP_TO_GROUND:'CLAMP_TO_GROUND',RELATIVE_TO_GROUND:'RELATIVE_TO_GROUND'},
  Polyline3DInteractiveElement:Element,Polygon3DInteractiveElement:Element,Marker3DInteractiveElement:Element,PinElement:Element} as unknown as GoogleMaps3DLibrary;
const options=()=>({names:true,onTrail:vi.fn(),onBuilding:vi.fn()});
describe('Google uses Rockdev’s same OSM feature source, preferences and actions',()=>{
  it('renders an independent road with the shared styling and ground clamping',()=>{
    const element=createGoogleOsmElement(sdk,{key:'road',kind:'ROAD',geometry:{type:'LineString',coordinates:[[-9,38],[-9.01,38.01]]},properties:{name:'Owned road',kind:'major_road'}},options()) as unknown as Element;
    expect(element.options).toMatchObject({altitudeMode:'CLAMP_TO_GROUND',strokeColor:'#f4d399',strokeWidth:3,outerColor:'#554d43'});
    expect(element.attributes['aria-label']).toBe('OSM road: Owned road');
  });
  it('preserves the trail classification, restricted casing and inspection action',()=>{
    const feature:OsmSceneFeature={key:'path',kind:'TRAIL',geometry:{type:'LineString',coordinates:[[-9,38],[-9.01,38.01]]},properties:{name:'Private path',trailClass:'PATH',accessClass:'PRIVATE'}};
    const callbacks=options(),element=createGoogleOsmElement(sdk,feature,callbacks) as unknown as Element;
    expect(element.options).toMatchObject({altitudeMode:'CLAMP_TO_GROUND',strokeWidth:2.5,path:[{lng:-9,lat:38},{lng:-9.01,lat:38.01}]});
    expect(element.attributes['aria-label']).toBe('OSM trail: Private path');
    element.dispatchEvent(new Event('gmp-click'));expect(callbacks.onTrail).toHaveBeenCalledWith(feature.properties);
  });
  it('keeps OSM place and road labels distinct from trail geometry',()=>{
    const element=createGoogleOsmElement(sdk,{key:'road',kind:'LABEL',geometry:{type:'LineString',coordinates:[[-9,38],[-9.01,38.01]]},properties:{'name:pt':'Rua local'}},options()) as unknown as Element;
    expect(element.options).toMatchObject({label:'Rua local',position:{lng:-9.01,lat:38.01}});
    expect(element.options).not.toHaveProperty('path');
  });
  it('hides POI text while retaining its category symbol when labels are disabled',()=>{
    const element=createGoogleOsmElement(sdk,{key:'poi',kind:'POI',geometry:{type:'Point',coordinates:[-9,38]},properties:{name:'Café local',kind:'cafe'}},{...options(),names:false}) as unknown as Element;
    expect(element.options.label).toBe('');expect(String((element.children[0] as Element).options.glyphSrc)).toMatch(/^data:image\/svg\+xml/);
  });
  it('keeps OSM building holes and routes picking to Rockdev building facts',()=>{
    const ring=[[-9,38],[-9.01,38],[-9.01,38.01],[-9,38]],callbacks=options();
    const element=createGoogleOsmElement(sdk,{key:'building',kind:'BUILDING',geometry:{type:'Polygon',coordinates:[ring]},properties:{height:12,min_height:3}},callbacks) as unknown as Element;
    expect(element.options).not.toHaveProperty('path');expect(element.path).toHaveLength(4);
    element.dispatchEvent(new Event('gmp-click'));expect(callbacks.onBuilding).toHaveBeenCalledWith(expect.objectContaining({heightMetres:12}));
  });
  it('does not silently replace interactive building picking with a plain polygon',()=>{
    const fallback={...sdk,Polygon3DInteractiveElement:undefined,Polygon3DElement:Element} as unknown as GoogleMaps3DLibrary;
    expect(()=>createGoogleOsmElement(fallback,{key:'b',kind:'BUILDING',geometry:{type:'Polygon',coordinates:[[[-9,38],[-9.01,38],[-9.01,38.01],[-9,38]]]},properties:{}},options())).toThrow('Interactive OSM building');
  });
});

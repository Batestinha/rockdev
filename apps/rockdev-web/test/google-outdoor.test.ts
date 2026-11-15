import {describe,expect,it,vi} from 'vitest';
import {outdoorWayFacts} from '@topomare/rockexplorer/map/vocabulary';
import {createGoogleOsmElements} from '../src/google-osm-elements.js';
class Element extends EventTarget {
  attributes=new Map<string,string>();children:Element[]=[];
  constructor(readonly options:Record<string,unknown>){super();}
  setAttribute(name:string,value:string){this.attributes.set(name,value);}
  append(child:Element){this.children.push(child);}
}
const sdk={Polyline3DInteractiveElement:Element,Polyline3DElement:Element,Marker3DInteractiveElement:Element,PinElement:Element,
  AltitudeMode:{CLAMP_TO_GROUND:'CLAMP_TO_GROUND'}};
describe('native Google outdoor display',()=>{
  it('retains true gaps, aligned outer strokes and picking on every native fragment',()=>{
    const p={highway:'path',surface:'asphalt',sac_scale:'demanding_mountain_hiking',trail_visibility:'bad',access:'private'},onTrail=vi.fn();
    const result=createGoogleOsmElements(sdk as never,{key:'owned',kind:'TRAIL',geometry:{type:'LineString',coordinates:[[-9,39],[-9.001,39.001]]},properties:p},
      {names:true,onTrail,onBuilding:vi.fn()}) as unknown as Element[];
    const style=outdoorWayFacts(p);
    expect(result.length).toBeGreaterThan(3);expect(result.length).toBeLessThanOrEqual(144);
    for(let i=0;i<result.length;i+=3){
      expect(result[i+1]!.options.strokeColor).toBe(style.casing);
      expect(result[i+2]!.options).toMatchObject({strokeColor:style.color,strokeWidth:style.width,altitudeMode:'CLAMP_TO_GROUND'});
      expect(result[i]!.options.path).toEqual(result[i+2]!.options.path);
      expect(result[i+1]!.options.path).toEqual(result[i+2]!.options.path);
    }
    for(const element of result){expect(element.options).not.toHaveProperty('strokeDasharray');element.dispatchEvent(new Event('gmp-click'));}
    expect(onTrail).toHaveBeenCalledTimes(result.length);expect(onTrail).toHaveBeenCalledWith(p);
  });
  it('suppresses named POI labels when names are disabled',()=>{
    const result=createGoogleOsmElements(sdk as never,{key:'spring',kind:'POI',geometry:{type:'Point',coordinates:[-9,39]},properties:{kind:'spring',name:'Nascente'}},
      {names:false,onTrail:vi.fn(),onBuilding:vi.fn()});
    expect(result).toEqual([]);
  });
});

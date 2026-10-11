import {describe,expect,it,vi} from 'vitest';
import {outdoorWayFacts} from '@topomare/rockdev-contracts';
import {createGoogleOsmElement} from '../src/google-osm-elements.js';
class Element extends EventTarget {
  attributes=new Map<string,string>();children:Element[]=[];
  constructor(readonly options:Record<string,unknown>){super();}
  setAttribute(name:string,value:string){this.attributes.set(name,value);}
  append(child:Element){this.children.push(child);}
}
const sdk={Polyline3DInteractiveElement:Element,Polyline3DElement:Element,Marker3DInteractiveElement:Element,PinElement:Element,
  AltitudeMode:{CLAMP_TO_GROUND:'CLAMP_TO_GROUND'}};
describe('native Google outdoor display',()=>{
  it('retains shared colors and proportions with solid native lines and full picking attributes',()=>{
    const p={highway:'path',surface:'asphalt',sac_scale:'demanding_mountain_hiking',trail_visibility:'bad',access:'private'},onTrail=vi.fn();
    const result=createGoogleOsmElement(sdk as never,{key:'owned',kind:'TRAIL',geometry:{type:'LineString',coordinates:[[-9,39],[-9.001,39.001]]},properties:p},
      {names:true,onTrail,onBuilding:vi.fn()}) as unknown as Element;
    const style=outdoorWayFacts(p);
    expect(result.options).toMatchObject({strokeColor:style.color,strokeWidth:style.width,outerColor:style.casing,altitudeMode:'CLAMP_TO_GROUND'});
    expect(result.options).not.toHaveProperty('strokeDasharray');result.dispatchEvent(new Event('gmp-click'));expect(onTrail).toHaveBeenCalledWith(p);
  });
  it('uses the shared colored pictogram and respects disabled names',()=>{
    const result=createGoogleOsmElement(sdk as never,{key:'spring',kind:'POI',geometry:{type:'Point',coordinates:[-9,39]},properties:{kind:'spring',name:'Nascente'}},
      {names:false,onTrail:vi.fn(),onBuilding:vi.fn()}) as unknown as Element;
    expect(result.options.label).toBe('');expect(decodeURIComponent(String(result.children[0]!.options.glyphSrc))).toContain('#36734b');
  });
});

import {describe,it,expect,vi} from 'vitest';
import {createGoogleAccessLine} from '../src/google-access-line.js';
import type {GoogleMaps3DLibrary} from '../src/google-maps-loader.js';
import type {WorkspaceAccessOverlay} from '../src/workspace-approach-map.js';

class Plain extends EventTarget {
  attributes=new Map<string,string>();
  constructor(readonly options:Record<string,unknown>){super();}
  setAttribute(key:string,value:string){this.attributes.set(key,value);}
}
class Interactive extends Plain {}
const sdk={Polyline3DElement:Plain,Polyline3DInteractiveElement:Interactive,
  AltitudeMode:{CLAMP_TO_GROUND:'CLAMP_TO_GROUND'}} as unknown as GoogleMaps3DLibrary;
const line:WorkspaceAccessOverlay['lines'][number]={lineId:'shared',coordinates:[[-9.09,38.44],[-9.08,38.45]],preferred:true,
  choices:[{approachId:'a',pathId:'first',name:'Ridge',preferred:true,preferenceTier:0},
    {approachId:'b',pathId:'second',name:'Valley',preferred:false,preferenceTier:null}]};

describe('Google saved access lines',()=>{
  it('uses an interactive SDK line and opens every shared-line alternative',()=>{
    const open=vi.fn(),element=createGoogleAccessLine(sdk,line,open) as unknown as Interactive;
    expect(element).toBeInstanceOf(Interactive);
    const event=new Event('gmp-click'),stop=vi.spyOn(event,'stopPropagation');element.dispatchEvent(event);
    expect(open).toHaveBeenCalledExactlyOnceWith(line.choices);expect(stop).toHaveBeenCalledOnce();
    expect(element.attributes.get('aria-label')).toBe('Ridge, Valley');
  });
  it('preserves complete coordinates, ground clamping and preferred styling',()=>{
    const element=createGoogleAccessLine(sdk,line,vi.fn()) as unknown as Interactive;
    expect(element.options).toEqual({path:[{lng:-9.09,lat:38.44},{lng:-9.08,lat:38.45}],
      altitudeMode:'CLAMP_TO_GROUND',drawsOccludedSegments:true,strokeColor:'#f59e0b',strokeWidth:7,zIndex:320});
    const other=createGoogleAccessLine(sdk,{...line,preferred:false},vi.fn()) as unknown as Interactive;
    expect(other.options).toMatchObject({strokeColor:'#2f855a',strokeWidth:4,zIndex:300});
  });
  it('uses non-interactive geometry while drawing, without intercepting map gestures',()=>{
    const element=createGoogleAccessLine(sdk,line,undefined) as unknown as Plain;
    expect(element).toBeInstanceOf(Plain);expect(element).not.toBeInstanceOf(Interactive);
    const event=new Event('gmp-click'),stop=vi.spyOn(event,'stopPropagation');element.dispatchEvent(event);
    expect(stop).not.toHaveBeenCalled();expect(element.options.path).toHaveLength(2);
  });
  it('does not substitute an interactive line if a drawing-only constructor is unavailable',()=>{
    const {Polyline3DElement:unused,...withoutPlain}=sdk;void unused;
    expect(createGoogleAccessLine(withoutPlain,line,undefined)).toBeUndefined();
  });
});

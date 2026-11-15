import {describe,it,expect,vi} from 'vitest';
import {createGoogleAccessLines} from '../src/google-access-line.js';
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
    const open=vi.fn(),element=createGoogleAccessLines(sdk,line,open)[0] as unknown as Interactive;
    expect(element).toBeInstanceOf(Interactive);
    const event=new Event('gmp-click'),stop=vi.spyOn(event,'stopPropagation');element.dispatchEvent(event);
    expect(open).toHaveBeenCalledExactlyOnceWith(line.choices);expect(stop).toHaveBeenCalledOnce();
    expect(element.attributes.get('aria-label')).toBe('Ridge, Valley');
  });
  it('preserves complete coordinates, ground clamping and preferred styling',()=>{
    const element=createGoogleAccessLines(sdk,line,vi.fn())[0] as unknown as Interactive;
    expect(element.options).toEqual({path:[{lng:-9.09,lat:38.44},{lng:-9.08,lat:38.45}],
      altitudeMode:'CLAMP_TO_GROUND',drawsOccludedSegments:true,strokeColor:'#e58b00',strokeWidth:5,outerColor:'#fffdf7',outerWidth:.4,zIndex:320});
    const other=createGoogleAccessLines(sdk,{...line,preferred:false},vi.fn())[0] as unknown as Interactive;
    expect(other.options).toMatchObject({strokeColor:'#7c3aed',strokeWidth:4,zIndex:300});
  });
  it('uses non-interactive geometry while drawing, without intercepting map gestures',()=>{
    const element=createGoogleAccessLines(sdk,line,undefined)[0] as unknown as Plain;
    expect(element).toBeInstanceOf(Plain);expect(element).not.toBeInstanceOf(Interactive);
    const event=new Event('gmp-click'),stop=vi.spyOn(event,'stopPropagation');element.dispatchEvent(event);
    expect(stop).not.toHaveBeenCalled();expect(element.options.path).toHaveLength(2);
  });
  it('does not substitute an interactive line if a drawing-only constructor is unavailable',()=>{
    const {Polyline3DElement:unused,...withoutPlain}=sdk;void unused;
    expect(createGoogleAccessLines(withoutPlain,line,undefined)).toEqual([]);
  });
  it('dashes only the connector and keeps every followed bend and shared action',()=>{
    const coordinates:[number,number][]=[[-9.09,38.44],[-9.0898,38.44],[-9.0898,38.44005],[-9.08985,38.44005],[-9.08985,38.441]];
    const open=vi.fn(),elements=createGoogleAccessLines(sdk,{...line,coordinates,connectorRanges:[[0,1]]},open) as unknown as Interactive[];
    expect(elements.length).toBeGreaterThan(2);
    expect(elements.at(-1)!.options.path).toEqual(coordinates.slice(1).map(([lng,lat])=>({lng,lat})));
    expect(elements.slice(0,-2).every(element=>(element.options.path as {lat:number}[]).every(point=>point.lat===38.44))).toBe(true);
    for(const element of elements){expect(element.attributes.get('aria-label')).toBe('Ridge, Valley');element.dispatchEvent(new Event('gmp-click'));}
    expect(open).toHaveBeenCalledTimes(elements.length);expect(open).toHaveBeenLastCalledWith(line.choices);
  });
});

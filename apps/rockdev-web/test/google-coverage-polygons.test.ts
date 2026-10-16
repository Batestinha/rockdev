import { describe, expect, it } from "vitest";
import { createGoogleCoveragePolygon, googleCoverageFillColor, googleCoveragePath,createGoogleContainerPolygons } from "../src/google-coverage-polygons.js";
import type { GoogleMaps3DLibrary, GooglePolygonConstructor } from "../src/google-maps-loader.js";
import {googleHitHighlight} from '../src/google-hit-highlight.js';
import {runInNewContext} from 'node:vm';

const ring:GeoJSON.Position[]=[[-9.1,38.4],[-9.09,38.4],[-9.09,38.41],[-9.1,38.4]];
function sdk(interactive:GooglePolygonConstructor|undefined,plain:GooglePolygonConstructor|undefined):GoogleMaps3DLibrary{
  return {AltitudeMode:{CLAMP_TO_GROUND:'CLAMP_TO_GROUND',RELATIVE_TO_GROUND:'RELATIVE_TO_GROUND'},
    Map3DElement:class{} as never,
    MarkerElement:class {} as never,Marker3DInteractiveElement:class{} as never,PinElement:class{} as never,
    Polyline3DInteractiveElement:class{} as never,
    ...(interactive?{Polygon3DInteractiveElement:interactive}:{}),...(plain?{Polygon3DElement:plain}:{})};
}

describe('Google 3D scan coverage polygons',()=>{
  it('keeps the native SDK error when it comes from the isolated frame',()=>{
    const error=runInNewContext('new Error("zIndex cannot be negative")');
    class Rejected{constructor(){throw error;}}
    expect(()=>createGoogleCoveragePolygon(sdk(undefined,Rejected as unknown as GooglePolygonConstructor),[ring],
      {fillColor:'#12345640',strokeColor:'#123456',strokeWidth:0,zIndex:-30})).toThrow('zIndex cannot be negative');
  });
  it('uses configured colors for both Google container strokes and translucent fills',()=>{
    const calls:Record<string,unknown>[]=[];
    class Polygon {path:unknown;constructor(options:Record<string,unknown>){calls.push(options);}}
    createGoogleContainerPolygons(sdk(Polygon as unknown as GooglePolygonConstructor,undefined),[ring],'SECTOR',true,{REGION:'#123456',AREA:'#654321',SECTOR:'#ABCDEF'});
    expect(calls).toEqual([expect.objectContaining({strokeColor:'#ABCDEF',fillColor:'#ABCDEF1f',strokeWidth:3})]);
    googleHitHighlight(sdk(Polygon as unknown as GooglePolygonConstructor,undefined),{kind:'PLACE',objectType:'SECTOR',geometry:{type:'Polygon',coordinates:[ring]}} as never,
      {REGION:'#123456',AREA:'#654321',SECTOR:'#ABCDEF'});
    expect(calls[1]).toMatchObject({strokeColor:'#ABCDEF',fillColor:'#ABCDEF1f',strokeWidth:5});
  });
  it('uses one interactive coloured boundary with a lower, noninteractive dark casing',()=>{
    const calls:{interactive:boolean;options:Record<string,unknown>|undefined}[]=[];
    class Interactive {path:unknown;constructor(options?:Record<string,unknown>){calls.push({interactive:true,options});}}
    class Plain {path:unknown;constructor(options?:Record<string,unknown>){calls.push({interactive:false,options});}}
    const {polygon,casing}=createGoogleContainerPolygons(sdk(Interactive as unknown as GooglePolygonConstructor,Plain as unknown as GooglePolygonConstructor),[ring],'AREA',true);
    expect(polygon.interactive).toBe(true);expect(casing?.interactive).toBe(false);
    expect(calls).toEqual([{interactive:true,options:expect.objectContaining({strokeColor:'#22D3EE',strokeWidth:3,fillColor:'#22D3EE1f',zIndex:13})},
      {interactive:false,options:expect.objectContaining({strokeColor:'#172B36',strokeWidth:5,fillColor:'#00000000',zIndex:12})}]);
  });
  it('assigns the path after construction and omits empty inner paths',()=>{
    let options:Record<string,unknown>|undefined;
    class Interactive {path:unknown;innerPaths:unknown;constructor(value?:Record<string,unknown>){options=value;}}
    const polygon=createGoogleCoveragePolygon(sdk(Interactive as unknown as GooglePolygonConstructor,undefined),[ring],
      {fillColor:'#12345640',strokeColor:'#123456',strokeWidth:1.5});
    expect(options).not.toHaveProperty('path');expect(options).not.toHaveProperty('innerPaths');
    expect(polygon.interactive).toBe(true);expect(polygon.element.path).toEqual(googleCoveragePath(ring));
    expect(polygon.element.innerPaths).toBeUndefined();
    expect(options).toMatchObject({drawsOccludedSegments:true});
  });

  it('falls back to a noninteractive polygon without failing the map',()=>{
    class Broken {constructor(){throw new Error('interactive unavailable');}}
    class Plain {path:unknown;innerPaths:unknown;}
    const polygon=createGoogleCoveragePolygon(sdk(Broken as unknown as GooglePolygonConstructor,Plain as unknown as GooglePolygonConstructor),
      [ring,[[-9.098,38.401],[-9.097,38.401],[-9.097,38.402],[-9.098,38.401]]],
      {fillColor:'#12345640',strokeColor:'#123456',strokeWidth:2});
    expect(polygon.interactive).toBe(false);expect([...polygon.element.innerPaths!]).toHaveLength(1);
  });

  it('rejects malformed rings before creating an SDK element',()=>{
    class Plain {path:unknown;}
    expect(()=>createGoogleCoveragePolygon(sdk(undefined,Plain as unknown as GooglePolygonConstructor),
      [[[-9.1,38.4],[-9.09,38.4],[-9.09,38.41],[-9.1,38.405]]],
      {fillColor:'#12345640',strokeColor:'#123456',strokeWidth:2})).toThrow(/not closed/u);
  });

  it('keeps the shared solid coverage opacity in CSS color form',()=>{
    expect(googleCoverageFillColor('#15803d',.38)).toBe('#15803d61');
    expect(googleCoverageFillColor('#15803d',0)).toBe('#15803d00');
  });
});

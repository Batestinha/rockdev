import {afterEach,describe,expect,it,vi} from 'vitest';
import {Event as CesiumEvent,GroundPrimitive,JulianDate,Color,MaterialAppearance} from 'cesium';
import {CesiumRockPatternFills} from '../src/cesium-rock-patterns.js';
import {CesiumSceneOverlays} from '../src/cesium-scene-overlays.js';
import {googleThematicFeatures} from '../src/google-thematic-features.js';
import {MIXED_ROCK_COLOR,rockPatternMeanColor,rockPatternPixels,rockTypeColor} from '../src/rock-type-pattern.js';
import type {ThematicFeature} from '../src/thematic-features.js';

const square=[[-9,38],[-8,38],[-8,39],[-9,39],[-9,38]];
const mixed:ThematicFeature={key:'geo:1',name:'Granite and schist',color:MIXED_ROCK_COLOR,opacity:.5,highlight:false,stack:0,
  rockTypeIds:['granite','schist'],mixed:true,geometry:{type:'Polygon',coordinates:[square]}};
const single:ThematicFeature={...mixed,key:'geo:2',rockTypeIds:['granite'],mixed:false,color:rockTypeColor(['granite'])};
const rgb=(hex:string)=>[1,3,5].map(at=>parseInt(hex.slice(at,at+2),16));
function stubCanvas(){
  vi.stubGlobal('ImageData',class{constructor(readonly data:Uint8ClampedArray,readonly width:number,readonly height:number){}});
  class Canvas{width=0;height=0;getContext(){return {putImageData:()=>{}};}}
  vi.stubGlobal('HTMLCanvasElement',Canvas);vi.stubGlobal('HTMLImageElement',class{});vi.stubGlobal('ImageBitmap',class{});vi.stubGlobal('OffscreenCanvas',class{});
  vi.stubGlobal('document',Object.assign(new EventTarget(),{hidden:false,createElement:()=>new Canvas()}));
}
afterEach(()=>{vi.unstubAllGlobals();});

describe('mixed rock types in 3D',()=>{
  it('summarises the 2D stripe texture rather than a fixed beige',()=>{
    const mean=rgb(rockPatternMeanColor(mixed.rockTypeIds!)),pixels=rockPatternPixels(mixed.rockTypeIds!).data;
    const red=pixels.filter((_,i)=>i%4===0).reduce((a,b)=>a+b,0)/(pixels.length/4);
    expect(mean[0]).toBe(Math.round(red));
    expect(rockPatternMeanColor(mixed.rockTypeIds!)).not.toBe(MIXED_ROCK_COLOR);
    // Granite (plutonic red) and schist (metamorphic violet) keep a visibly different mix than granite and sandstone.
    expect(rockPatternMeanColor(['granite','sandstone'])).not.toBe(rockPatternMeanColor(mixed.rockTypeIds!));
  });
  it('fills Google mixed polygons with the stripe mean and single types with their legend colour',()=>{
    const options:Record<string,unknown>[]=[];
    class Polygon{path:unknown;innerPaths:unknown;constructor(value:Record<string,unknown>){options.push(value);}remove(){}}
    googleThematicFeatures({AltitudeMode:{CLAMP_TO_GROUND:'ground'},Polygon3DElement:Polygon,Polyline3DElement:Polygon} as never,[mixed,single],()=>{});
    expect(options[0]).toMatchObject({fillColor:rockPatternMeanColor(mixed.rockTypeIds!)+'80',strokeColor:MIXED_ROCK_COLOR});
    expect(options.find(o=>o.fillColor===rockTypeColor(['granite'])+'80')).toBeDefined();
  });
  it('draws Cesium stripes as one flat, unpickable classification per pattern and swaps only when ready',()=>{
    stubCanvas();
    const ground={add:vi.fn(),lowerToBottom:vi.fn(),remove:vi.fn()},postRender=new CesiumEvent();
    const viewer={isDestroyed:()=>false,scene:{groundPrimitives:ground,postRender,requestRender:vi.fn()}};
    const fills=new CesiumRockPatternFills(viewer as never);
    expect(ground.lowerToBottom).toHaveBeenCalled();
    fills.sync([mixed,{...mixed,key:'geo:3'},single]);
    const pending=fills.pendingPrimitives!;expect(pending.length).toBe(1);
    const primitive=pending.get(0) as GroundPrimitive;
    expect(primitive.appearance).toBeInstanceOf(MaterialAppearance);
    expect((primitive.appearance as MaterialAppearance).flat).toBe(true);
    expect(primitive.allowPicking).toBe(false);
    expect(primitive.appearance.material.uniforms.color).toEqual(Color.WHITE.withAlpha(.5));
    postRender.raiseEvent();expect(fills.pendingPrimitives).toBe(pending);
    Object.defineProperty(primitive,'ready',{value:true});postRender.raiseEvent();expect(fills.pendingPrimitives).toBeUndefined();
    fills.sync([mixed,{...mixed,key:'geo:3'},single]);expect(fills.pendingPrimitives).toBeUndefined();
    fills.destroy();expect(ground.remove).toHaveBeenCalled();
  });
  it('falls back to the stripe mean as a solid entity fill without material support',()=>{
    vi.stubGlobal('window',new EventTarget());stubCanvas();
    const viewer={canvas:new EventTarget(),isDestroyed:()=>false,useDefaultRenderLoop:true,
      scene:{postUpdate:new CesiumEvent(),requestRender:vi.fn()},creditDisplay:{addStaticCredit:vi.fn(),removeStaticCredit:vi.fn()},
      dataSources:{add:vi.fn(async()=>{}),remove:vi.fn()},camera:{moveStart:new CesiumEvent(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0}};
    const overlays=new CesiumSceneOverlays(viewer as never,()=>0);
    overlays.sync({hierarchyPlaces:[],thematicFeatures:[mixed,single]} as never,{west:-10,east:-7,south:37,north:40,zoom:10});
    const fill=(key:string)=>overlays.thematic.entities.getById(`thematic:${key}:0`)!.polygon!.material!.getValue(JulianDate.now()).color;
    expect(fill('geo:1')).toEqual(Color.fromCssColorString(rockPatternMeanColor(mixed.rockTypeIds!)).withAlpha(.5));
    expect(fill('geo:2')).toEqual(Color.fromCssColorString(rockTypeColor(['granite'])).withAlpha(.5));
    overlays.destroy();
  });
});

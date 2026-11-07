import {describe,it,expect,vi} from 'vitest';
import {createGoogleParkingMarker,GOOGLE_PARKING_MARKER_SIZE} from '../src/google-parking-marker.js';
import type {GoogleMaps3DLibrary} from '../src/google-maps-loader.js';

// The shared marker bitmap needs a browser canvas; the pin's pixels are not what this test checks.
vi.mock('../src/presentation-registry.js',()=>({markerImage:(kind:string)=>{if(kind!=='PARKING')throw new Error('unexpected marker '+kind);return {width:2,height:2,data:new Uint8ClampedArray(16)};}}));
vi.mock('../src/place-artwork.js',()=>({artworkRevision:()=>'art'}));

class Pin {
  constructor(readonly options:Record<string,unknown>){}
}
class Template {content={children:[] as unknown[],append(...nodes:unknown[]){this.children.push(...nodes);}};}
class Marker {
  position?:{lng:number;lat:number};title='';zIndex=0;attributes=new Map<string,string>();children:Template[]=[];
  constructor(readonly options:Record<string,unknown>){}
  setAttribute(key:string,value:string){this.attributes.set(key,value);}
  append(child:unknown){if(!(child instanceof Template))throw Error('Plain HTML is not rendered by Marker3DElement');this.children.push(child);}
}
const sdk={Marker3DInteractiveElement:Marker,PinElement:Pin,AltitudeMode:{CLAMP_TO_GROUND:'CLAMP_TO_GROUND'}} as unknown as GoogleMaps3DLibrary;
/** A frame window that owns its own canvas, image and template elements, as the Google frame does. */
function frameWindow(){
  const canvases:unknown[]=[];
  const document={createElement(tag:string){
    if(tag==='canvas'){const canvas={width:0,height:0,getContext:()=>({putImageData(){}}),toDataURL:()=>'data:image/png;base64,parking-pin'};canvases.push(canvas);return canvas;}
    if(tag==='template')return new Template();
    return {tag,src:'',alt:'x',width:0,height:0};
  }};
  return {window:{document,ImageData:class{constructor(readonly data:Uint8ClampedArray,readonly width:number,readonly height:number){}}} as unknown as Window,canvases};
}
describe('Google parking markers',()=>{
  it('draws the shared parking pin inside a frame-owned template and exposes the parking identity to keyboard and hover users',()=>{
    const frame=frameWindow();
    const marker=createGoogleParkingMarker(sdk,{name:'North lay-by',coordinate:[-9.09,38.44]},frame.window) as unknown as Marker;
    expect(marker.position).toEqual({lng:-9.09,lat:38.44});expect(marker.title).toBe('North lay-by');
    expect(marker.attributes.get('aria-label')).toBe('Parking: North lay-by');
    expect(marker.options).toMatchObject({altitudeMode:'CLAMP_TO_GROUND',drawsWhenOccluded:true,sizePreserved:true});
    expect(marker.children).toHaveLength(1);
    const image=marker.children[0]!.content.children[0] as {tag:string;src:string;alt:string;width:number;height:number};
    expect(image).toMatchObject({tag:'img',src:'data:image/png;base64,parking-pin',alt:'',width:GOOGLE_PARKING_MARKER_SIZE,height:GOOGLE_PARKING_MARKER_SIZE});
  });
  it('allocates distinct templates per parking identity, even at the same coordinates, from one cached pin per frame',()=>{
    const frame=frameWindow(),parking={name:'Shared location',coordinate:[-9.09,38.44] as const};
    const a=createGoogleParkingMarker(sdk,parking,frame.window) as unknown as Marker,b=createGoogleParkingMarker(sdk,parking,frame.window) as unknown as Marker;
    expect(a).not.toBe(b);expect(a.children[0]).not.toBe(b.children[0]);
    expect(frame.canvases).toHaveLength(1);
  });
});

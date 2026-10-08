import {describe,it,expect} from 'vitest';
import {createGoogleParkingMarker} from '../src/google-parking-marker.js';
import type {GoogleMaps3DLibrary} from '../src/google-maps-loader.js';

class Pin {
  constructor(readonly options:Record<string,unknown>){}
}
class Marker {
  position?:{lng:number;lat:number};title='';zIndex=0;attributes=new Map<string,string>();children:Pin[]=[];
  constructor(readonly options:Record<string,unknown>){}
  setAttribute(key:string,value:string){this.attributes.set(key,value);}
  append(child:unknown){if(!(child instanceof Pin))throw Error('Plain HTML is not rendered by Marker3DElement');this.children.push(child);}
}
const sdk={Marker3DInteractiveElement:Marker,PinElement:Pin,AltitudeMode:{CLAMP_TO_GROUND:'CLAMP_TO_GROUND'}} as unknown as GoogleMaps3DLibrary;
describe('Google parking markers',()=>{
  it('uses a supported P glyph and exposes the parking identity to keyboard and hover users',()=>{
    const marker=createGoogleParkingMarker(sdk,{name:'North lay-by',coordinate:[-9.09,38.44]}) as unknown as Marker;
    expect(marker.position).toEqual({lng:-9.09,lat:38.44});expect(marker.title).toBe('North lay-by');
    expect(marker.attributes.get('aria-label')).toBe('Parking: North lay-by');
    expect(marker.options).toMatchObject({altitudeMode:'CLAMP_TO_GROUND',drawsWhenOccluded:true,sizePreserved:true});
    expect(marker.children).toHaveLength(1);expect(marker.children[0]?.options).toMatchObject({glyphText:'P',glyphColor:'#ffffff'});
  });
  it('allocates distinct SDK glyphs for separate parking identities, even at the same coordinates',()=>{
    const parking={name:'Shared location',coordinate:[-9.09,38.44] as const};
    const a=createGoogleParkingMarker(sdk,parking) as unknown as Marker,b=createGoogleParkingMarker(sdk,parking) as unknown as Marker;
    expect(a).not.toBe(b);expect(a.children[0]).not.toBe(b.children[0]);
  });
});

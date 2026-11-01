import {ROCK_TYPE_LEAVES} from '@topomare/rockdev-contracts';
const colors=new Map(ROCK_TYPE_LEAVES.map(t=>[t.id,t.color!]));
export const MIXED_ROCK_COLOR='#b7a594';
export const rockTypeColor=(types:readonly string[])=>types.length>1?MIXED_ROCK_COLOR:colors.get(types[0]??'')??'#969b99';
export const rockPatternId=(types:readonly string[])=>'rockdev-rock-stripes:'+types.join(',');
/** A small style texture, never a raster representation of the geological data. */
export function rockPatternPixels(types:readonly string[]){
  const palette=types.map(id=>colors.get(id)??'#969b99');if(!palette.length)palette.push('#969b99');
  const data=new Uint8ClampedArray(32*32*4);
  for(let y=0;y<32;y++)for(let x=0;x<32;x++){
    const stripe=Math.floor(((x+y)%32)/4),color=stripe%3===2?MIXED_ROCK_COLOR:palette[stripe%palette.length]!;
    const at=(y*32+x)*4;for(let c=0;c<3;c++)data[at+c]=parseInt(color.slice(1+2*c,3+2*c),16);data[at+3]=255;
  }
  return {width:32,height:32,data};
}
export function rockPatternCanvas(types:readonly string[],doc:Document=document){
  const canvas=doc.createElement('canvas'),pixels=rockPatternPixels(types);canvas.width=32;canvas.height=32;
  canvas.getContext('2d')!.putImageData(new ImageData(pixels.data,32,32),0,0);return canvas;
}
/** Solid stand-in for engines without fill patterns (Google 3D): the mean of
 * the exact stripe texture 2D draws, so its hue still reflects the components. */
export function rockPatternMeanColor(types:readonly string[]){
  const {data}=rockPatternPixels(types),sum=[0,0,0],count=data.length/4;
  for(let i=0;i<data.length;i+=4)for(let c=0;c<3;c++)sum[c]=sum[c]!+data[i+c]!;
  return '#'+sum.map(v=>Math.round(v/count).toString(16).padStart(2,'0')).join('');
}

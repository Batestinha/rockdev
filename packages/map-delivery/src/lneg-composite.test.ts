import {describe,it,expect} from 'vitest';
import {compositeLnegPixels} from './lneg-composite.js';
const polygon=(west:number,south:number,east:number,north:number)=>({type:'Polygon' as const,
  coordinates:[[[west,south],[east,south],[east,north],[west,north],[west,south]]] as [number,number][][]});
const pixels=(red:number,blue:number)=>{const value=Buffer.alloc(256*256*4);
  for(let i=0;i<value.length;i+=4){value[i]=red;value[i+2]=blue;value[i+3]=255;}return value;};
describe('composite LNEG tile',()=>{
  it('uses the finest polygon and keeps missing local pixels transparent',()=>{
    const fine=pixels(255,0),coarse=pixels(0,255);
    for(let row=0;row<256;row++)fine[(row*256+32)*4+3]=0;
    const features=[{unit:{scale:50000 as const},geometry:polygon(-1.5,0,-.7,1.5)},
      {unit:{scale:200000 as const},geometry:polygon(-1.5,0,0,1.5)}];
    const maps=[{id:'fine',scale:50000 as const,footprint:polygon(-1.5,0,-.7,1.5),pixels:fine},
      {id:'coarse',scale:200000 as const,footprint:polygon(-1.5,0,0,1.5),pixels:coarse}];
    const result=compositeLnegPixels(8,127,127,features,maps);
    expect(result.pixels[(128*256+32)*4+3]).toBe(0);
    expect(result.pixels[(128*256+64)*4]).toBe(255);
    expect(result.pixels[(128*256+200)*4+2]).toBe(255);
    expect(result.usedMapIds).toEqual(['fine','coarse']);
  });
  it('lists both sheets at a seam without changing the selected scale',()=>{
    const maps=[{id:'west',scale:50000 as const,footprint:polygon(-1.5,0,-.7,1.5),pixels:pixels(1,0)},
      {id:'east',scale:50000 as const,footprint:polygon(-.7,0,0,1.5),pixels:pixels(2,0)}];
    const result=compositeLnegPixels(8,127,127,[{unit:{scale:50000},geometry:polygon(-1.5,0,0,1.5)}],maps);
    expect(result.usedMapIds).toEqual(['west','east']);
  });
});

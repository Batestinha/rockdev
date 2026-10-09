import {crc32,deflateSync} from 'node:zlib';
import {describe,expect,it} from 'vitest';
import sharp from 'sharp';
import {displayTerrainPixels} from '../src/display-terrain-png.js';

const chunk=(name:string,data:Buffer)=>{
  const type=Buffer.from(name),length=Buffer.alloc(4),crc=Buffer.alloc(4);
  length.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));
  return Buffer.concat([length,type,data,crc]);
};
function terrain(filter:number,{alpha=255,oversized=false}={}){
  const width=256,stride=width*4,raw=Buffer.alloc((stride+1)*256+(oversized?1:0)),pixels=Buffer.alloc(stride*256);
  for(let at=0;at<pixels.length;at+=4){pixels[at]=128;pixels[at+1]=at%233;pixels[at+2]=at%251;pixels[at+3]=at%7?alpha:0;}
  for(let y=0;y<256;y++){
    raw[y*(stride+1)]=filter;
    for(let x=0;x<stride;x++){
      const at=y*stride+x,a=x>=4?pixels[at-4]!:0,b=y?pixels[at-stride]!:0,c=y&&x>=4?pixels[at-stride-4]!:0;
      const p=a+b-c,pa=Math.abs(p-a),pb=Math.abs(p-b),pc=Math.abs(p-c);
      const predictor=filter===0?0:filter===1?a:filter===2?b:filter===3?Math.floor((a+b)/2):pa<=pb&&pa<=pc?a:pb<=pc?b:c;
      raw[y*(stride+1)+x+1]=(pixels[at]!-predictor)&255;
    }
  }
  const header=Buffer.alloc(13);header.writeUInt32BE(256);header.writeUInt32BE(256,4);header[8]=8;header[9]=6;
  return {pixels,png:Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',header),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))])};
}
describe('display-only terrain PNG adaptation',()=>{
  it.each([0,1,2,3,4])('preserves every valid elevation and neutralizes nodata without premultiplication: filter %s',async filter=>{
    const {pixels,png}=terrain(filter),before=Buffer.from(png),result=await displayTerrainPixels(png);
    // Independent native decoder verifies our input is a valid PNG, including
    // all five filter types; the production adapter never depends on Sharp.
    expect(Buffer.compare(await sharp(png).raw().toBuffer(),pixels)).toBe(0);
    expect(result.width).toBe(256);expect(result.height).toBe(256);
    for(let at=0;at<pixels.length;at+=4)if(!pixels[at+3])pixels.set([128,0,0,255],at);
    expect(Buffer.compare(Buffer.from(result.data),pixels)).toBe(0);
    expect(png).toEqual(before);
  });
  it('rejects checksum corruption, unknown alpha, oversized inflation and incomplete PNGs',async()=>{
    const valid=terrain(0).png,bad=Buffer.from(valid);bad[32]=bad[32]!^1;
    await expect(displayTerrainPixels(bad)).rejects.toThrow('checksum');
    await expect(displayTerrainPixels(terrain(0,{alpha:127}).png)).rejects.toThrow('validity alpha');
    await expect(displayTerrainPixels(terrain(0,{oversized:true}).png)).rejects.toThrow('Oversized');
    await expect(displayTerrainPixels(valid.subarray(0,valid.length-1))).rejects.toThrow('Incomplete');
  });
});

import {describe,it,expect} from 'vitest';
import {exifGps,readPhotoGps,photoPositionSource} from '../src/photo-gps.js';
function fixture(lat='N',lon='W',little=true){
  const bytes=new Uint8Array(160),v=new DataView(bytes.buffer);
  bytes.set(little?[73,73]:[77,77]);v.setUint16(2,42,little);v.setUint32(4,8,little);
  v.setUint16(8,1,little);v.setUint16(10,0x8825,little);v.setUint16(12,4,little);v.setUint32(14,1,little);v.setUint32(18,26,little);
  v.setUint16(26,4,little);
  for(const [i,tag,type,count,value] of [[0,1,2,2,lat.charCodeAt(0)],[1,2,5,3,80],[2,3,2,2,lon.charCodeAt(0)],[3,4,5,3,104]]){
    const at=28+i!*12;v.setUint16(at,tag!,little);v.setUint16(at+2,type!,little);v.setUint32(at+4,count!,little);
    if(type===2)bytes[at+8]=value!;else v.setUint32(at+8,value!,little);
  }
  for(const [offset,parts] of [[80,[38,26,24]],[104,[9,6,0]]] as const)for(let i=0;i<3;i++){v.setUint32(offset+i*8,parts[i]!,little);v.setUint32(offset+i*8+4,1,little);}
  return bytes;
}
function container(kind:'jpeg'|'png'|'webp',exif=fixture()){
  if(kind==='jpeg')return new Blob([new Uint8Array([255,216,255,225,0,exif.length+8]),new TextEncoder().encode('Exif\0\0'),exif,new Uint8Array([255,218])]);
  if(kind==='png'){
    const head=new Uint8Array([137,80,78,71,13,10,26,10,0,0,0,0,101,88,73,102]);new DataView(head.buffer).setUint32(8,exif.length);
    return new Blob([head,exif,new Uint8Array(4)]);
  }
  const head=new Uint8Array(20);head.set(new TextEncoder().encode('RIFF'),0);head.set(new TextEncoder().encode('WEBPEXIF'),8);new DataView(head.buffer).setUint32(16,exif.length,true);
  return new Blob([head,exif]);
}
describe('photo GPS',()=>{
  it.each([true,false])('reads bounded TIFF rational coordinates, endian=%s',little=>{
    expect(exifGps(fixture('N','W',little))).toEqual([-9.1,38.44]);expect(exifGps(fixture('S','E',little))).toEqual([9.1,-38.44]);
  });
  it.each(['jpeg','png','webp'] as const)('reads %s container metadata without interpreting pixels',async kind=>{
    expect(await readPhotoGps(container(kind))).toEqual([-9.1,38.44]);
  });
  it('accepts zero coordinates and ignores EXIF image orientation',()=>{
    const bytes=fixture('N','E'),v=new DataView(bytes.buffer);for(const at of [80,88,96,104,112,120])v.setUint32(at,0,true);
    expect(exifGps(bytes)).toEqual([0,0]);
  });
  it('rejects missing hemisphere, invalid ratios, range and truncation',()=>{
    expect(()=>exifGps(fixture('X'))).toThrow('hemisphere');
    const ratio=fixture();new DataView(ratio.buffer).setUint32(84,0,true);expect(()=>exifGps(ratio)).toThrow('denominator');
    const range=fixture();new DataView(range.buffer).setUint32(80,91,true);expect(()=>exifGps(range)).toThrow('range');
    expect(()=>exifGps(fixture().subarray(0,100))).toThrow('Truncated');
  });
  it('does not invent coordinates for untagged or unsupported photographs',async()=>{
    expect(await readPhotoGps(new Blob([new Uint8Array([255,216,255,218])]))).toBeUndefined();
    await expect(readPhotoGps(new Blob(['unsupported']))).rejects.toThrow('JPEG');
  });
  it('uses GPS only for the original rounded coordinates',()=>{
    expect(photoPositionSource([-9.10000001,38.44],-9.1,38.44)).toBe('GPS');
    expect(photoPositionSource([-9.1,38.44],-9.1001,38.44)).toBe('MANUAL');
    expect(photoPositionSource(undefined,0,0)).toBe('MANUAL');
  });
});

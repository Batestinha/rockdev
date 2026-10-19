import {crc32,deflateSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import Pbf from 'pbf';
import {zxyToTileId} from 'pmtiles';

export const terrainCoordinate=(x,y=100)=>[(7777*256+x+.5)/(2**14*256)*360-180,
  Math.atan(Math.sinh(Math.PI*(1-2*(6310*256+y+.5)/(2**14*256))))*180/Math.PI];
/** Owned hill and nodata fixtures exercise the browser's actual HTTP ranges,
 * PMTiles directory, PNG decoder and cumulative elevation calculation. */
export function approachTerrainFixture(gap=false){
  const chunk=(name,data)=>{const type=Buffer.from(name),length=Buffer.alloc(4),crc=Buffer.alloc(4);
    length.writeUInt32BE(data.length);crc.writeUInt32BE(crc32(Buffer.concat([type,data])));return Buffer.concat([length,type,data,crc]);};
  const raw=Buffer.alloc((256*4+1)*256),ihdr=Buffer.alloc(13);
  ihdr.writeUInt32BE(256);ihdr.writeUInt32BE(256,4);ihdr[8]=8;ihdr[9]=6;
  for(let y=0;y<256;y++)for(let x=0;x<256;x++){
    const encoded=Math.round((100+Math.max(0,60-Math.abs(x-128))+32768)*256),offset=y*(256*4+1)+1+x*4;
    raw[offset]=encoded>>>16;raw[offset+1]=encoded>>>8&255;raw[offset+2]=encoded&255;raw[offset+3]=gap&&x>=120&&x<=135?0:255;
  }
  const png=Buffer.concat([Buffer.from([137,80,78,71,13,10,26,10]),chunk('IHDR',ihdr),chunk('IDAT',deflateSync(raw)),chunk('IEND',Buffer.alloc(0))]);
  const index=new Pbf();for(const value of [1,zxyToTileId(14,7777,6310),1,png.length,1])index.writeVarint(value);
  const directory=Buffer.from(index.finish()),metadata=Buffer.from('{}'),header=Buffer.alloc(127),offset=127+directory.length+metadata.length;
  header.write('PMTiles');header[7]=3;
  for(const [at,value] of [[8,127],[16,directory.length],[24,127+directory.length],[32,metadata.length],[40,offset],[48,0],
    [56,offset],[64,png.length],[72,1],[80,1],[88,1]])header.writeBigUInt64LE(BigInt(value),at);
  header[96]=1;header[97]=1;header[98]=1;header[99]=2;header[100]=14;header[101]=14;header[118]=14;
  const low=terrainCoordinate(0,255),high=terrainCoordinate(255,0),centre=terrainCoordinate(128,128);
  for(const [at,value] of [[102,low[0]],[106,low[1]],[110,high[0]],[114,high[1]],[119,centre[0]],[123,centre[1]]])header.writeInt32LE(Math.round(value*1e7),at);
  const bytes=Buffer.concat([header,directory,metadata,png]);
  return {bytes,sha256:createHash('sha256').update(bytes).digest('hex'),coverage:{type:'Polygon',coordinates:[[
    terrainCoordinate(0,0),terrainCoordinate(255,0),terrainCoordinate(255,255),terrainCoordinate(0,255),terrainCoordinate(0,0)]]}};
}

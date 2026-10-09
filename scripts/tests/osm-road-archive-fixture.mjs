import Pbf from 'pbf';
import {zxyToTileId} from 'pmtiles';

/** Small real PMTiles v3 archive of procedurally owned roads. The compiled
 * browser uses its normal range transport, decoder and renderer in this test. */
export function osmRoadArchiveFixture(lon=-9.15,lat=38.75){
  const entries=[];let offset=0;
  for(let z=6;z<=15;z++){
    const n=2**z,px=(lon+180)/360*n,py=(1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*n;
    const x=Math.floor(px),y=Math.floor(py),cx=Math.round((px-x)*4096),cy=Math.round((py-y)*4096);
    const width=Math.max(1,Math.round(.008/360*n*4096)),zig=n=>n<0?-2*n-1:2*n;
    const tile=new Pbf();tile.writeMessage(3,(_,layer)=>{
      layer.writeStringField(1,'roads');
      layer.writeStringField(3,'kind');layer.writeStringField(3,'name');
      layer.writeMessage(4,(_,value)=>value.writeStringField(1,'major_road'),null);
      layer.writeMessage(4,(_,value)=>value.writeStringField(1,'Owned test road'),null);
      layer.writeMessage(2,(_,feature)=>{
        feature.writeVarintField(1,1);feature.writePackedVarint(2,[0,0,1,1]);feature.writeVarintField(3,2);
        feature.writePackedVarint(4,[9,zig(cx-width),zig(cy),10,zig(width*2),0]);
      },null);
      layer.writeVarintField(5,4096);layer.writeVarintField(15,2);
    },null);
    tile.writeMessage(3,(_,layer)=>{
      layer.writeStringField(1,'trails');
      for(const key of ['name','trailClass','accessClass'])layer.writeStringField(3,key);
      for(const value of ['Owned independent trail','PATH','PUBLIC'])layer.writeMessage(4,(_,v)=>v.writeStringField(1,value),null);
      layer.writeMessage(2,(_,feature)=>{
        feature.writeVarintField(1,2);feature.writePackedVarint(2,[0,0,1,1,2,2]);feature.writeVarintField(3,2);
        feature.writePackedVarint(4,[9,zig(cx-width),zig(cy+24),10,zig(width*2),0]);
      },null);
      layer.writeVarintField(5,4096);layer.writeVarintField(15,2);
    },null);
    const data=Buffer.from(tile.finish());entries.push({z,x,y,tileId:zxyToTileId(z,x,y),offset,data});offset+=data.length;
  }
  const index=new Pbf();index.writeVarint(entries.length);let last=0;
  for(const entry of entries){index.writeVarint(entry.tileId-last);last=entry.tileId;}
  for(const entry of entries)index.writeVarint(1);
  for(const entry of entries)index.writeVarint(entry.data.length);
  for(const entry of entries)index.writeVarint(entry.offset+1);
  const directory=Buffer.from(index.finish()),metadata=Buffer.from(JSON.stringify({vector_layers:[
    {id:'roads',fields:{kind:'String',name:'String'}},{id:'trails',fields:{name:'String',trailClass:'String',accessClass:'String'}}]}));
  const header=Buffer.alloc(127);header.write('PMTiles');header[7]=3;
  const uint64=(at,value)=>header.writeBigUInt64LE(BigInt(value),at),dataOffset=127+directory.length+metadata.length;
  for(const [at,value] of [[8,127],[16,directory.length],[24,127+directory.length],[32,metadata.length],[40,dataOffset],[48,0],
    [56,dataOffset],[64,offset],[72,entries.length],[80,entries.length],[88,entries.length]])uint64(at,value);
  header[96]=1;header[97]=1;header[98]=1;header[99]=1;header[100]=6;header[101]=15;header[118]=15;
  for(const [at,value] of [[102,lon-.1],[106,lat-.1],[110,lon+.1],[114,lat+.1],[119,lon],[123,lat]])header.writeInt32LE(Math.round(value*1e7),at);
  return {bytes:Buffer.concat([header,directory,metadata,...entries.map(entry=>entry.data)]),entries};
}

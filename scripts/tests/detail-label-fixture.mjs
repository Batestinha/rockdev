import {writeFile,readFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {execFileSync} from 'node:child_process';
import assert from 'node:assert/strict';
import Pbf from 'pbf';
import {zxyToTileId} from 'pmtiles';
import {classifyOutdoorSequence} from '../build-outdoor-display.ts';
export async function detailLabelTiles(runtime){
 const root=resolve(import.meta.dirname,'../..'),python=process.env.ROCKDEV_LABEL_PYTHON;
 assert(python&&resolve(python)===python,'Use the task-owned pinned pyosmium environment');
 const extraction=JSON.parse(execFileSync(python,[join(root,'scripts/tests/detail-osm-fixture.py'),root,runtime],{encoding:'utf8',timeout:30000,maxBuffer:65536}));
 const input=join(runtime,'labels.geojsonseq'),output=join(runtime,'display.geojsonseq');
 const classification=await classifyOutdoorSequence(input,output),features=(await readFile(output,'utf8')).trim().split('\n').map(s=>JSON.parse(s));
 const labels=features.filter(f=>f.tippecanoe.layer.startsWith('label_'));
 const evidence={extraction,classification,labels:labels.map(f=>({properties:f.properties,geometry:f.geometry}))};
 const fallback=[{tippecanoe:{layer:'places'},geometry:{coordinates:[-9.15,38.75]},properties:{name:'Portugal',kind:'country',min_zoom:3}},
  {tippecanoe:{layer:'places'},geometry:{coordinates:[-9.15,38.82]},properties:{name:'Área administrativa',kind:'county',min_zoom:8}}];
 const result={evidence,tile(z,x,y){
  const project=([lng,lat])=>[Math.round(((lng+180)/360*2**z-x)*4096),Math.round(((1-Math.asinh(Math.tan(lat*Math.PI/180))/Math.PI)/2*2**z-y)*4096)];
  const zig=n=>n<0?-2*n-1:2*n;
  const pbf=new Pbf();
  for(const name of ['label_points','label_lines','places']){
   const selected=[...labels,...fallback].filter(f=>f.tippecanoe.layer===name).map((f,i)=>({...f,index:i+1,point:project(f.geometry.coordinates)})).filter(f=>f.point.every(n=>n>=-8&&n<=4104));
   pbf.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,name);const keys=[],values=[];
    for(const f of selected)for(const [key,value] of Object.entries(f.properties)){if(!keys.includes(key))keys.push(key);if(!values.some(v=>v===value))values.push(value);}
    for(const key of keys)layer.writeStringField(3,key);
    for(const value of values)layer.writeMessage(4,(_,v)=>{if(typeof value==='boolean')v.writeBooleanField(7,value);else if(typeof value==='number')v.writeDoubleField(3,value);else v.writeStringField(1,String(value));},null);
    for(const f of selected)layer.writeMessage(2,(_,v)=>{v.writeVarintField(1,f.index);v.writePackedVarint(2,Object.entries(f.properties).flatMap(([k,x])=>[keys.indexOf(k),values.indexOf(x)]));v.writeVarintField(3,1);v.writePackedVarint(4,[9,zig(f.point[0]),zig(f.point[1])]);},null);
    layer.writeVarintField(5,4096);layer.writeVarintField(15,2);
   },null);
  }
  return Buffer.from(pbf.finish());
 }};
 result.archive=policy=>{
  const entries=[];let offset=0;
  for(let z=0;z<=16;z++){
   const n=2**z,x=Math.floor((-9.15+180)/360*n),y=Math.floor((1-Math.asinh(Math.tan(38.75*Math.PI/180))/Math.PI)/2*n),data=result.tile(z,x,y);
   entries.push({tileId:zxyToTileId(z,x,y),data,offset});offset+=data.length;
  }
  const index=new Pbf();index.writeVarint(entries.length);let last=0;
  for(const e of entries){index.writeVarint(e.tileId-last);last=e.tileId;}
  for(const e of entries)index.writeVarint(1);
  for(const e of entries)index.writeVarint(e.data.length);
  for(const e of entries)index.writeVarint(e.offset+1);
  const directory=Buffer.from(index.finish()),metadata=Buffer.from(JSON.stringify({name:'topomare.rockdev.osm-labels.v1',description:JSON.stringify({labelPolicyVersion:policy}),vector_layers:[{id:'label_points',fields:{}},{id:'label_lines',fields:{}}]}));
  const header=Buffer.alloc(127);header.write('PMTiles');header[7]=3;const dataOffset=127+directory.length+metadata.length;
  for(const [at,value] of [[8,127],[16,directory.length],[24,127+directory.length],[32,metadata.length],[40,dataOffset],[48,0],[56,dataOffset],[64,offset],[72,entries.length],[80,entries.length],[88,entries.length]])header.writeBigUInt64LE(BigInt(value),at);
  header[96]=1;header[97]=1;header[98]=1;header[99]=1;header[100]=0;header[101]=16;header[118]=16;
  for(const [at,value] of [[102,-9.6],[106,36.9],[110,-6.1],[114,42.2],[119,-9.15],[123,38.75]])header.writeInt32LE(Math.round(value*1e7),at);
  return Buffer.concat([header,directory,metadata,...entries.map(e=>e.data)]);
 };
 return result;
}

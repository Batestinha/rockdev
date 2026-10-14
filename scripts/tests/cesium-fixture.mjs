// Owned synthetic planar 3D tile, not captured or derived from provider data.
export function cesiumFixture(base,{color=[.1,.55,.2,1],floorHeight=0}={}){
  const coordinates=[-2000,floorHeight,2000,2000,floorHeight,2000,2000,floorHeight,-2000,-2000,floorHeight,-2000];
  const positions=Buffer.from(new Float32Array(coordinates).buffer),normals=Buffer.from(new Float32Array(Array.from({length:4},()=>[0,1,0]).flat()).buffer);
  const indices=Buffer.from(new Uint16Array([0,1,2,0,2,3]).buffer);
  // A genuinely vertical, textured facade catches accidental nadir-raster
  // replacement that a flat green surface alone cannot distinguish.
  const facade=Buffer.from(new Float32Array([260,0,-150,500,0,-150,500,300,-150,260,300,-150]).buffer);
  const facadeNormals=Buffer.from(new Float32Array([0,0,1,0,0,1,0,0,1,0,0,1]).buffer);
  const uv=Buffer.from(new Float32Array([0,0,1,0,1,1,0,1]).buffer);
  const bin=Buffer.concat([positions,normals,indices,facade,facadeNormals,uv,indices]);
  const gltf={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1},indices:2,material:0},
      {attributes:{POSITION:3,NORMAL:4,TEXCOORD_0:5},indices:6,material:1}]}],
    materials:[{doubleSided:true,pbrMetallicRoughness:{baseColorFactor:color,metallicFactor:0,roughnessFactor:1}},
      {doubleSided:true,pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:1}}],
    images:[{uri:base+'/fixture/facade.png'}],textures:[{source:0}],
    buffers:[{byteLength:bin.length}],bufferViews:[{buffer:0,byteOffset:0,byteLength:48,target:34962},
      {buffer:0,byteOffset:48,byteLength:48,target:34962},{buffer:0,byteOffset:96,byteLength:12,target:34963},
      {buffer:0,byteOffset:108,byteLength:48,target:34962},{buffer:0,byteOffset:156,byteLength:48,target:34962},
      {buffer:0,byteOffset:204,byteLength:32,target:34962},{buffer:0,byteOffset:236,byteLength:12,target:34963}],
    accessors:[{bufferView:0,componentType:5126,count:4,type:'VEC3',min:[-2000,floorHeight,-2000],max:[2000,floorHeight,2000]},
      {bufferView:1,componentType:5126,count:4,type:'VEC3'},{bufferView:2,componentType:5123,count:6,type:'SCALAR'},
      {bufferView:3,componentType:5126,count:4,type:'VEC3',min:[260,0,-150],max:[500,300,-150]},
      {bufferView:4,componentType:5126,count:4,type:'VEC3'},{bufferView:5,componentType:5126,count:4,type:'VEC2'},
      {bufferView:6,componentType:5123,count:6,type:'SCALAR'}]};
  const json=Buffer.from(JSON.stringify(gltf)),padded=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]),
    header=Buffer.alloc(20),binHeader=Buffer.alloc(8);
  header.writeUInt32LE(0x46546c67,0);header.writeUInt32LE(2,4);header.writeUInt32LE(28+padded.length+bin.length,8);
  header.writeUInt32LE(padded.length,12);header.writeUInt32LE(0x4e4f534a,16);
  binHeader.writeUInt32LE(bin.length,0);binHeader.writeUInt32LE(0x004e4942,4);
  const lon=-9.15*Math.PI/180,lat=38.75*Math.PI/180,height=100,n=6378137/Math.sqrt(1-.00669437999014*Math.sin(lat)**2);
  const transform=[-Math.sin(lon),Math.cos(lon),0,0,
    -Math.sin(lat)*Math.cos(lon),-Math.sin(lat)*Math.sin(lon),Math.cos(lat),0,
    Math.cos(lat)*Math.cos(lon),Math.cos(lat)*Math.sin(lon),Math.sin(lat),0,
    (n+height)*Math.cos(lat)*Math.cos(lon),(n+height)*Math.cos(lat)*Math.sin(lon),(n*(1-.00669437999014)+height)*Math.sin(lat),1];
  return {glb:Buffer.concat([header,padded,binHeader,bin]),tileset:{asset:{version:'1.1'},geometricError:1000,
    root:{boundingVolume:{box:[0,0,150,2000,0,0,0,2000,0,0,0,160]},geometricError:0,transform,
      content:{uri:base+'/fixture/surface.glb'}}}};
}

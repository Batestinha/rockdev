import {cesiumFixture} from './cesium-fixture.mjs';

// Owned geometry: a beach, an 80 m vertical cliff and its plateau. Never a
// capture of provider terrain. The camera starts 30 m from the face.
export function cesiumCliffFixture(base){
  const basic=cesiumFixture(base),positions=[],normals=[],indices=[];
  const quad=(a,b,c,d,normal)=>{const i=positions.length/3;positions.push(...a,...b,...c,...d);
    for(let n=0;n<4;n++)normals.push(...normal);indices.push(i,i+1,i+2,i,i+2,i+3);};
  quad([-500,0,500],[500,0,500],[500,0,0],[-500,0,0],[0,1,0]);
  quad([-500,0,0],[500,0,0],[500,80,0],[-500,80,0],[0,0,1]);
  quad([-500,80,0],[500,80,0],[500,80,-500],[-500,80,-500],[0,1,0]);
  const buffers=[new Float32Array(positions),new Float32Array(normals),new Uint32Array(indices)];
  let offset=0;const views=buffers.map((buffer,i)=>{const view={buffer:0,byteOffset:offset,byteLength:buffer.byteLength,target:i===2?34963:34962};offset+=buffer.byteLength;return view;});
  const gltf={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1},indices:2,material:0}]}],
    materials:[{doubleSided:true,pbrMetallicRoughness:{baseColorFactor:[.62,.58,.42,1],metallicFactor:0,roughnessFactor:1}}],
    buffers:[{byteLength:offset}],bufferViews:views,accessors:[
      {bufferView:0,componentType:5126,count:positions.length/3,type:'VEC3',min:[-500,0,-500],max:[500,80,500]},
      {bufferView:1,componentType:5126,count:normals.length/3,type:'VEC3'},
      {bufferView:2,componentType:5125,count:indices.length,type:'SCALAR'}]};
  const json=Buffer.from(JSON.stringify(gltf)),padded=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]),header=Buffer.alloc(20),binHeader=Buffer.alloc(8);
  header.writeUInt32LE(0x46546c67,0);header.writeUInt32LE(2,4);header.writeUInt32LE(28+padded.length+offset,8);
  header.writeUInt32LE(padded.length,12);header.writeUInt32LE(0x4e4f534a,16);binHeader.writeUInt32LE(offset,0);binHeader.writeUInt32LE(0x004e4942,4);
  basic.tileset.root.boundingVolume={box:[0,0,40,500,0,0,0,500,0,0,0,41]};
  return {...basic,glb:Buffer.concat([header,padded,binHeader,...buffers.map(b=>Buffer.from(b.buffer))])};
}

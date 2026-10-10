import {cesiumFixture} from './cesium-fixture.mjs';

// Procedurally owned geometry only. Sixteen blocks, two refinement levels,
// textured roofs/walls and >170k triangles: not a captured provider mesh.
function block(base,cx,cz,detail){
  const positions=[],normals=[],uv=[],indices=[];
  const quad=(a,b,c,d,n)=>{const offset=positions.length/3;positions.push(...a,...b,...c,...d);
    for(let i=0;i<4;i++)normals.push(...n);uv.push(0,0,1,0,1,1,0,1);indices.push(offset,offset+2,offset+1,offset,offset+3,offset+2);};
  const side=detail?64:4,size=1000/side;
  for(let x=0;x<side;x++)for(let z=0;z<side;z++){
    const west=cx-500+x*size,south=cz-500+z*size;
    quad([west,0,south],[west+size,0,south],[west+size,0,south+size],[west,0,south+size],[0,1,0]);
  }
  const count=detail?16:4,spacing=1000/count;
  for(let x=0;x<count;x++)for(let z=0;z<count;z++){
    const west=cx-500+x*spacing+spacing*.2,south=cz-500+z*spacing+spacing*.2,width=spacing*.55,height=15+(x*7+z*11)%65;
    const a=[west,0,south],b=[west+width,0,south],c=[west+width,0,south+width],d=[west,0,south+width];
    const high=p=>[p[0],height,p[2]],A=high(a),B=high(b),C=high(c),D=high(d);
    quad(A,B,C,D,[0,1,0]);quad(a,b,B,A,[0,0,-1]);quad(b,c,C,B,[1,0,0]);quad(c,d,D,C,[0,0,1]);quad(d,a,A,D,[-1,0,0]);
  }
  const buffers=[new Float32Array(positions),new Float32Array(normals),new Float32Array(uv),new Uint32Array(indices)],views=[];
  let offset=0;for(const [i,buffer] of buffers.entries()){views.push({buffer:0,byteOffset:offset,byteLength:buffer.byteLength,target:i===3?34963:34962});offset+=buffer.byteLength;}
  const gltf={asset:{version:'2.0'},scene:0,scenes:[{nodes:[0]}],nodes:[{mesh:0}],
    meshes:[{primitives:[{attributes:{POSITION:0,NORMAL:1,TEXCOORD_0:2},indices:3,material:0}]}],
    materials:[{doubleSided:true,pbrMetallicRoughness:{baseColorTexture:{index:0},metallicFactor:0,roughnessFactor:1}}],
    textures:[{source:0}],images:[{uri:base+'/fixture/facade.png'}],buffers:[{byteLength:offset}],bufferViews:views,
    accessors:[{bufferView:0,componentType:5126,count:positions.length/3,type:'VEC3',min:[cx-500,0,cz-500],max:[cx+500,80,cz+500]},
      {bufferView:1,componentType:5126,count:normals.length/3,type:'VEC3'},
      {bufferView:2,componentType:5126,count:uv.length/2,type:'VEC2'},
      {bufferView:3,componentType:5125,count:indices.length,type:'SCALAR'}]};
  const json=Buffer.from(JSON.stringify(gltf)),padded=Buffer.concat([json,Buffer.alloc((4-json.length%4)%4,32)]),header=Buffer.alloc(20),binHeader=Buffer.alloc(8);
  header.writeUInt32LE(0x46546c67,0);header.writeUInt32LE(2,4);header.writeUInt32LE(28+padded.length+offset,8);
  header.writeUInt32LE(padded.length,12);header.writeUInt32LE(0x4e4f534a,16);binHeader.writeUInt32LE(offset,0);binHeader.writeUInt32LE(0x004e4942,4);
  return {glb:Buffer.concat([header,padded,binHeader,...buffers.map(buffer=>Buffer.from(buffer.buffer))]),triangles:indices.length/3};
}
export function cesiumCityFixture(base,{height=100,refinementRise=0}={}){
  const basic=cesiumFixture(base),assets=new Map([['/fixture/surface.glb',basic.glb]]),children=[];let triangles=0;
  for(let x=0;x<4;x++)for(let z=0;z<4;z++){
    const cx=-1500+x*1000,cz=-1500+z*1000,bounds={box:[cx,-cz,40,500,0,0,0,500,0,0,0,41]};
    for(const fine of [false,true]){
      const result=block(base,cx,cz,fine);assets.set(`/fixture/city-${x}-${z}-${fine?'fine':'coarse'}.glb`,result.glb);if(fine)triangles+=result.triangles;
    }
    children.push({boundingVolume:bounds,geometricError:32,refine:'REPLACE',content:{uri:`${base}/fixture/city-${x}-${z}-coarse.glb`},
      children:[{boundingVolume:bounds,geometricError:0,
        ...(refinementRise?{transform:[1,0,0,0,0,1,0,0,0,0,1,0,0,0,refinementRise,1]}:{}),
        content:{uri:`${base}/fixture/city-${x}-${z}-fine.glb`}}]});
  }
  const root=basic.tileset.root;
  // Translate along the local up column; allows high-ground startup tests.
  for(let axis=0;axis<3;axis++)root.transform[12+axis]+=root.transform[8+axis]*(height-100);
  root.children=children;root.refine='REPLACE';root.geometricError=256;
  return {...basic,assets,triangles};
}

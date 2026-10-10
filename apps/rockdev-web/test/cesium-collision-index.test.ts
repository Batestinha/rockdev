import {describe,expect,it} from 'vitest';
import {Cartesian3,IntersectionTests,Matrix4,Ray,Transforms} from 'cesium';
import {CesiumCollisionIndex,type CollisionNumbers} from '../src/cesium-collision-index.js';

function mesh(){
  const vertices:number[]=[],indices:number[]=[];
  for(let y=0;y<=16;y++)for(let x=0;x<=16;x++)vertices.push(x,y,Math.sin(x)*Math.cos(y));
  for(let y=0;y<16;y++)for(let x=0;x<16;x++){const a=y*17+x;indices.push(a,a+1,a+17,a+1,a+18,a+17);}
  return {vertices:new Float32Array(vertices),indices:new Uint16Array(indices)};
}
function nativeHit(ray:Ray,vertices:CollisionNumbers,indices:CollisionNumbers,transform:Matrix4,cull:boolean){
  let nearest=Infinity;
  for(let i=0;i<indices.length;i+=3){
    const points=[0,1,2].map(n=>{const offset=indices[i+n]!*3;
      return Matrix4.multiplyByPoint(transform,new Cartesian3(vertices[offset],vertices[offset+1],vertices[offset+2]),new Cartesian3());});
    const t=IntersectionTests.rayTriangleParametric(ray,points[0]!,points[1]!,points[2]!,cull);
    if(t!==undefined&&t>=0)nearest=Math.min(nearest,t);
  }return nearest;
}
describe('conservative collision broad phase',()=>{
  it('retains exactly the native intersections across boundaries, slopes, scales and world transforms',()=>{
    const {vertices,indices}=mesh(),index=new CesiumCollisionIndex(vertices,indices);
    const enu=Transforms.eastNorthUpToFixedFrame(Cartesian3.fromDegrees(-9.15,38.75,2000));
    const scaled=Matrix4.multiplyByScale(enu,new Cartesian3(2,-3,.7),new Matrix4());
    let candidates=0,total=0;
    for(const transform of [Matrix4.IDENTITY,enu,scaled])for(const cull of [false,true])for(let n=0;n<100;n++){
      const x=n%5===0?n%17:(n*7.123)%20-2,y=n%7===0?n%17:(n*3.456)%20-2;
      const origin=Matrix4.multiplyByPoint(transform,new Cartesian3(x,y,100),new Cartesian3());
      const direction=Matrix4.multiplyByPointAsVector(transform,new Cartesian3(n%3===0?.001:0,0,-1),new Cartesian3());
      const ray=new Ray(origin,direction),selected=index.select(ray,transform);
      expect(nativeHit(ray,vertices,selected,transform,cull)).toBe(nativeHit(ray,vertices,indices,transform,cull));
      candidates+=selected.length;total+=indices.length;
    }
    expect(candidates/total).toBeLessThan(.15);expect(index.byteLength).toBe(CesiumCollisionIndex.requiredBytes(indices));
  });
  it('does not change the source buffers and falls back for a singular transform',()=>{
    const {vertices,indices}=mesh(),saved=indices.slice(),index=new CesiumCollisionIndex(vertices,indices);
    expect(index.select(new Ray(new Cartesian3(2,3,10),new Cartesian3(0,0,-1)),Matrix4.ZERO)).toBe(indices);
    expect(indices).toEqual(saved);
  });
});

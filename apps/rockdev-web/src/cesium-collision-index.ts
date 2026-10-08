import {Cartesian3,Matrix4,type Ray} from 'cesium';

type Numbers=ArrayBufferView&{readonly length:number;readonly [index:number]:number};
const GROUP=32*3;

/** Conservative broad phase only: returned indices retain their original
 * order and Cesium still performs the exact world-space triangle intersection.
 * Local bounds avoid rebuilding on transform changes. No model data escapes
 * this bounded, in-memory, static-display cache. */
export class CesiumCollisionIndex {
  private readonly bounds:Float64Array;
  private readonly candidates:Uint32Array;
  private readonly inverse=new Matrix4();
  private readonly origin=new Cartesian3();
  private readonly direction=new Cartesian3();
  readonly byteLength:number;
  static requiredBytes(indices:Numbers){return Math.ceil(indices.length/GROUP)*6*8+indices.length*4;}
  constructor(vertices:Numbers,private readonly indices:Numbers){
    this.bounds=new Float64Array(Math.ceil(indices.length/GROUP)*6);this.candidates=new Uint32Array(indices.length);
    this.byteLength=this.bounds.byteLength+this.candidates.byteLength;
    for(let first=0;first<indices.length;first+=GROUP){
      const b=first/GROUP*6;this.bounds.set([Infinity,Infinity,Infinity,-Infinity,-Infinity,-Infinity],b);
      for(let i=first;i<Math.min(first+GROUP,indices.length);i++)for(let axis=0;axis<3;axis++){
        const value=vertices[indices[i]!*3+axis]!;
        this.bounds[b+axis]=Math.min(this.bounds[b+axis]!,value);this.bounds[b+3+axis]=Math.max(this.bounds[b+3+axis]!,value);
      }
      for(let axis=0;axis<3;axis++){
        const lo=this.bounds[b+axis]!,hi=this.bounds[b+3+axis]!;
        // Expand outwards for floating-point error in inverse transforms.
        const pad=1e-4+Math.max(Math.abs(lo),Math.abs(hi))*Number.EPSILON*64;
        this.bounds[b+axis]=lo-pad;this.bounds[b+3+axis]=hi+pad;
      }
    }
  }
  select(ray:Ray,transform:Matrix4):Numbers{
    // Unsupported/singular transforms always use the full native query.
    const m=transform,det=m[0]!*(m[5]!*m[10]!-m[9]!*m[6]!)-m[4]!*(m[1]!*m[10]!-m[9]!*m[2]!)+m[8]!*(m[1]!*m[6]!-m[5]!*m[2]!);
    if(m[3]!==0||m[7]!==0||m[11]!==0||m[15]!==1||!Number.isFinite(det)||Math.abs(det)<1e-24)return this.indices;
    try{Matrix4.inverse(transform,this.inverse);}catch{return this.indices;}
    Matrix4.multiplyByPoint(this.inverse,ray.origin,this.origin);
    Matrix4.multiplyByPointAsVector(this.inverse,ray.direction,this.direction);
    const o=[this.origin.x,this.origin.y,this.origin.z],d=[this.direction.x,this.direction.y,this.direction.z];
    if(![...o,...d].every(Number.isFinite))return this.indices;
    let count=0;
    for(let first=0;first<this.indices.length;first+=GROUP){
      const b=first/GROUP*6;let near=0,far=Infinity,hit=true;
      for(let axis=0;axis<3;axis++){
        const lo=this.bounds[b+axis]!,hi=this.bounds[b+3+axis]!;
        if(!Number.isFinite(lo)||!Number.isFinite(hi))continue; // Never cull invalid bounds.
        if(d[axis]===0){if(o[axis]!<lo||o[axis]!>hi){hit=false;break;}continue;}
        const a=(lo-o[axis]!)/d[axis]!,z=(hi-o[axis]!)/d[axis]!;
        near=Math.max(near,Math.min(a,z));far=Math.min(far,Math.max(a,z));
        if(near>far){hit=false;break;}
      }
      if(hit)for(let i=first;i<Math.min(first+GROUP,this.indices.length);i++)this.candidates[count++]=this.indices[i]!;
    }
    return this.candidates.subarray(0,count);
  }
}
export type CollisionNumbers=Numbers;

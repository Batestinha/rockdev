import {describe,expect,it} from "vitest";
import {IDENTITY_SKETCH_TRANSFORM,clusterCentroid,fromLocalMetres,toLocalMetres,transformCluster,transformedHandle,translationFromHandle,translationMetres} from "./sketchCluster.js";

// Synthetic fixture: a square of four points, 100 m apart, around an arbitrary origin.
const origin:[number,number]=[-8.5,40.2];
const square=[[0,0],[100,0],[100,100],[0,100]].map(([east,north],index)=>({placeId:`p${index}`,coordinate:fromLocalMetres(origin,[east!,north!])}));
const local=(points:ReturnType<typeof transformCluster>)=>points.map(p=>toLocalMetres(origin,p.coordinate).map(v=>Math.round(v*1000)/1000));
const distance=(a:[number,number],b:[number,number])=>Math.hypot(a[0]-b[0],a[1]-b[1]);

describe("sketch cluster transform",()=>{
  it("leaves the cluster where it is under the identity",()=>{
    expect(local(transformCluster(square,IDENTITY_SKETCH_TRANSFORM))).toEqual([[0,0],[100,0],[100,100],[0,100]]);
  });
  it("round-trips the local metric frame",()=>{
    const back=fromLocalMetres(origin,toLocalMetres(origin,[-8.49,40.21]));
    expect(back[0]).toBeCloseTo(-8.49,9);expect(back[1]).toBeCloseTo(40.21,9);
  });
  it("translates every point by the same metres",()=>{
    const moved=local(transformCluster(square,{...IDENTITY_SKETCH_TRANSFORM,east:30,north:-20}));
    expect(moved).toEqual([[30,-20],[130,-20],[130,80],[30,80]]);
  });
  it("scales about the centroid, keeping it in place",()=>{
    const scaled=transformCluster(square,{...IDENTITY_SKETCH_TRANSFORM,scale:2});
    const centroid=clusterCentroid(scaled),before=clusterCentroid(square);
    expect(centroid[0]).toBeCloseTo(before[0],9);expect(centroid[1]).toBeCloseTo(before[1],9);
    const [a,b]=local(scaled);
    expect(distance(a as [number,number],b as [number,number])).toBeCloseTo(200,3);
  });
  it("rotates clockwise by positive degrees",()=>{
    const points=[{placeId:"c",coordinate:origin},{placeId:"n",coordinate:fromLocalMetres(origin,[0,100])}];
    const rotated=transformCluster(points,{...IDENTITY_SKETCH_TRANSFORM,rotationDegrees:90});
    const [centre,north]=rotated.map(p=>toLocalMetres(clusterCentroid(points),p.coordinate));
    // Measured from the pair's centroid: the north point ends 50 m east of it, the centre point 50 m west.
    expect(north![0]).toBeCloseTo(50,3);expect(north![1]).toBeCloseTo(0,3);
    expect(centre![0]).toBeCloseTo(-50,3);expect(centre![1]).toBeCloseTo(0,3);
  });
  it("applies scale, then rotation, then translation",()=>{
    const points=[{placeId:"c",coordinate:origin},{placeId:"n",coordinate:fromLocalMetres(origin,[0,100])}];
    const moved=transformCluster(points,{east:10,north:20,rotationDegrees:90,scale:2});
    const north=toLocalMetres(clusterCentroid(points),moved[1]!.coordinate);
    expect(north[0]).toBeCloseTo(110,3);expect(north[1]).toBeCloseTo(20,3);
  });
  it("moves the handle with the translation only, and recovers the translation from a dragged handle",()=>{
    const transform={east:-40,north:15,rotationDegrees:33,scale:1.7};
    const handle=transformedHandle(square,transform);
    const recovered=translationFromHandle(square,handle);
    expect(recovered.east).toBeCloseTo(-40,6);expect(recovered.north).toBeCloseTo(15,6);
    expect(translationMetres(transform)).toBeCloseTo(Math.hypot(40,15),9);
  });
  it("clamps the scale to the supported range",()=>{
    const [a,b]=local(transformCluster(square,{...IDENTITY_SKETCH_TRANSFORM,scale:40}));
    expect(distance(a as [number,number],b as [number,number])).toBeCloseTo(400,3);
  });
});

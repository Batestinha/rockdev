import {describe,expect,it} from 'vitest';
import {escarpments,faceThreshold,prominences,slopeDegrees,steepGround,ESCARPMENT_DEFAULTS,type ElevationGrid} from '../src/rockdev/detectors/terrain.js';

/** A hillside with a wall across it and three boulders — the same ground the regional fixtures use. */
const ground=(x:number,y:number)=>600+0.08*x+(y>180?18:0)+(Math.hypot(x-120,y-90)<4?3:0)+(Math.hypot(x-260,y-140)<3?2.4:0)+(Math.hypot(x-60,y-300)<5?4:0);
function grid(size:number,side=400,surface=ground,west=1000,south=2000):ElevationGrid{
  const count=Math.round(side/size),values=new Float32Array(count*count);
  for(let row=0;row<count;row++)for(let column=0;column<count;column++)values[row*count+column]=surface((column+0.5)*size,side-(row+0.5)*size);
  return {width:count,height:count,values,resolutionMetres:size,bounds:[west,south,west+side,south+side]};
}
const inside=(ring:[number,number][],[x,y]:[number,number])=>{let hit=false;for(let i=0,j=ring.length-1;i<ring.length;j=i++){const [ax,ay]=ring[i]!,[bx,by]=ring[j]!;if((ay>y)!==(by>y)&&x<(bx-ax)*(y-ay)/(by-ay)+ax)hit=!hit;}return hit;};

describe('terrain analysis',()=>{
  it('measures steepness, and nothing where there is no data',()=>{
    const flat=grid(2,40,(x)=>x),slope=slopeDegrees(flat);
    expect(slope[5*20+5]).toBeCloseTo(45,3);expect(slope[0]).toBeCloseTo(45,3);
    flat.values[5*20+5]=Number.NaN;
    expect(Number.isNaN(slopeDegrees(flat)[5*20+5]!)).toBe(true);
  });
  it('finds the wall as one escarpment with its height, at fine and at coarser pixels',()=>{
    for(const size of [2,5]){
      const found=escarpments(grid(size));
      expect(found).toHaveLength(1);
      const wall=found[0]!;
      expect(wall.metrics.heightMetres).toBeGreaterThanOrEqual(18);expect(wall.metrics.heightMetres).toBeLessThan(18+size*2);
      expect(wall.metrics.lengthMetres).toBeCloseTo(400,0);
      // It lies along y = 180 of the fixture, the whole width of the ground.
      expect(Math.abs(wall.centre[1]-(2000+180))).toBeLessThanOrEqual(size);expect(wall.centre[0]).toBeGreaterThan(1150);expect(wall.centre[0]).toBeLessThan(1250);
      expect(wall.outline[0]).toEqual(wall.outline.at(-1));expect(inside(wall.outline,wall.centre)).toBe(true);
      expect(wall.outline.every(([x,y])=>x>=1000&&x<=1400&&Math.abs(y-2180)<=size*2)).toBe(true);
    }
    // A hillside is not a wall, whatever the pixel size; and the threshold never drops under thirty degrees.
    expect(escarpments(grid(5,400,(x,y)=>x*0.4+y*0.1))).toEqual([]);
    expect(faceThreshold(ESCARPMENT_DEFAULTS,2)).toBe(45);expect(faceThreshold(ESCARPMENT_DEFAULTS,5)).toBeCloseTo(30.96,1);expect(faceThreshold(ESCARPMENT_DEFAULTS,10)).toBe(30);
    // A step lower than the minimum height is not reported.
    expect(escarpments(grid(2,400,(x,y)=>600+(y>180?4:0)))).toEqual([]);
  });
  it('finds the boulders as isolated rises and leaves the wall and the slope alone',()=>{
    const found=prominences(grid(1)).sort((a,b)=>a.centre[0]-b.centre[0]);
    // Height is counted from the highest ground touching the rise: here one pixel uphill, 0.08 m above its foot.
    expect(found.map(item=>item.metrics.heightMetres)).toEqual([3.9,2.9,2.3]);
    expect(found).toHaveLength(3);
    expect(found.map(item=>[Math.round((item.centre[0]-1000)/10)*10,Math.round((item.centre[1]-2000)/10)*10])).toEqual([[60,300],[120,90],[260,140]]);
    for(const boulder of found){expect(boulder.metrics.areaSquareMetres).toBeLessThan(100);expect(inside(boulder.outline,boulder.centre)).toBe(true);}
    // At two metres the smallest is still seen; something as large as a house is not a boulder.
    expect(prominences(grid(2)).length).toBe(3);
    expect(prominences(grid(2,400,(x,y)=>600+(Math.hypot(x-200,y-200)<30?6:0)))).toEqual([]);
    // A rise cut by the edge of the window belongs to the neighbouring cell's view of it.
    expect(prominences(grid(1,100,(x,y)=>600+(Math.hypot(x-1,y-50)<4?3:0)))).toEqual([]);
  });
  it('marks steep ground as a place to look, with no height claimed',()=>{
    const found=steepGround(grid(5,400,(x,y)=>600+(x>100&&x<260?(x-100)*0.7:x>=260?112:0)+y*0.01));
    expect(found).toHaveLength(1);
    expect(found[0]!.metrics.heightMetres).toBeNull();expect(found[0]!.metrics.areaSquareMetres).toBeGreaterThan(50_000);
    expect(found[0]!.metrics.faceSlopeDegrees).toBeCloseTo(35,0);
    expect(steepGround(grid(5,400,(x,y)=>600+x*0.2+y*0.1))).toEqual([]);
  });
  it('traces outlines that stay simple where pixels meet at a corner',()=>{
    // Two diagonal squares of steep ground joined by a single pixel bridge.
    const surface=(x:number,y:number)=>((x>20&&x<60&&y>20&&y<60)||(x>=60&&x<100&&y>=60&&y<100))?(x+y)*0.8:0;
    for(const area of steepGround(grid(5,120,surface),{minimumSlopeDegrees:28,minimumAreaSquareMetres:100,maximumAreaSquareMetres:1e9})){
      const ring=area.outline,seen=new Set<string>();
      for(const point of ring.slice(0,-1)){expect(seen.has(point.join())).toBe(false);seen.add(point.join());}
    }
  });
});

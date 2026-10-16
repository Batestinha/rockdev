import {describe,it,expect} from 'vitest';
import {generalizeLandFaces,type LandDisplayFace} from '../src/rockdev/land-display-generalization.js';

const square=(id:number,x:number,y:number,category:string|null,protect=false):LandDisplayFace=>({id,category,area:1,protected:protect,
  geometry:{type:'Polygon',coordinates:[[[x,y],[x+1,y],[x+1,y+1],[x,y+1],[x,y]]]}});
const grid=(center:string|null)=>Array.from({length:9},(_,i)=>square(i,i%3,Math.floor(i/3),i===4?center:'1',i!==4));
describe('natural land generalization',()=>{
  it('absorbs a small island into its adjacent region without moving coordinates',()=>{
    const input=grid('2'),before=JSON.stringify(input),labels=generalizeLandFaces(input,2);
    expect(labels.every(f=>f.category==='1')).toBe(true);expect(JSON.stringify(input)).toBe(before);
  });
  it('measures a dissolved region, not its source subdivision fragments',()=>{
    const input=grid('2');input[4]!.category='1';input[5]!.category='2';input[5]!.protected=false;
    expect(generalizeLandFaces(input,5).every(f=>f.category==='1')).toBe(true);
    const connected=[square(0,0,0,'1'),square(1,1,0,'1'),square(2,2,0,'1'),square(3,3,0,'2',true)];
    expect(generalizeLandFaces(connected,2).map(f=>f.category)).toEqual(['1','1','1','2']);
  });
  it('protects processing seams, source gaps and unknown classification',()=>{
    for(const category of [null,'UNKNOWN'])expect(generalizeLandFaces(grid(category),100)[4]!.category).toBe(category);
    const input=grid('2');input[4]!.protected=true;
    expect(generalizeLandFaces(input,100)[4]!.category).toBe('2');
    const island=[square(0,0,0,'1'),square(1,1,0,null,true)];
    expect(generalizeLandFaces(island,100).map(f=>f.category)).toEqual(['1',null]);
  });
  it('merges through shared edges, not corner contacts or nearby polygons',()=>{
    const input=[square(0,0,0,'1'),square(1,1,1,'2',true)];
    expect(generalizeLandFaces(input,100).map(f=>f.category)).toEqual(['1','2']);
  });
  it('chooses the longest shared boundary rather than the largest nearby region',()=>{
    const middle:LandDisplayFace={id:0,category:'2',area:2,protected:false,geometry:{type:'Polygon',coordinates:[[[0,0],[1,0],[2,0],[2,1],[1,1],[0,1],[0,0]]]}};
    const input=[middle,square(1,0,1,'5',true),square(2,1,1,'5',true),square(3,2,0,'1',true)];
    input[3]!.area=100;
    expect(generalizeLandFaces(input,3)[0]!.category).toBe('5');
  });
  it('updates areas and adjacency after each merge deterministically',()=>{
    const input=Array.from({length:9},(_,i)=>square(i,i,0,String(1+i%3)));
    const labels=generalizeLandFaces(input,4);
    expect(new Set(labels.map(f=>f.category)).size).toBeLessThan(3);
    expect(generalizeLandFaces(input,4)).toEqual(labels);
  });
  it('rejects unsafe geometry and malformed bounds',()=>{
    expect(()=>generalizeLandFaces(grid('2'),Infinity)).toThrow(/bound/);
    const input=grid('2');input[0]!.area=NaN;
    expect(()=>generalizeLandFaces(input,10)).toThrow(/face/);
  });
});

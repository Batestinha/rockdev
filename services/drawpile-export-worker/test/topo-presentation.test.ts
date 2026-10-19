import {describe,expect,it} from 'vitest';
import sharp from 'sharp';
import {activeRouteNumbers,ROUTE_PALETTE,routeInkColor,blendRouteInk,paintRoute,routeBottomAnchor,routeLabelsSvg} from '../src/topo-presentation.js';

describe('contributor-selected topo presentation',()=>{
  it('assigns dense visible numbers from immutable stable codes after an archive',()=>{
    const lines=[{lineId:'a',stableCode:'R000001'},{lineId:'b',stableCode:'R000002'},
      {lineId:'c',stableCode:'R000003'}];
    expect(activeRouteNumbers(lines,['c','a']).map(item=>[item.line.lineId,item.number])).toEqual([['a',1],['c',2]]);
    expect(activeRouteNumbers(lines,['a','b','c']).map(item=>item.number)).toEqual([1,2,3]);
  });
  it('preserves each selected color on dark and light photographs and converts legacy ink to the current pink',()=>{
    expect(routeInkColor(255,51,78)).toEqual([255,0,227]);
    for(const color of ROUTE_PALETTE){
      expect(routeInkColor(...color)).toEqual(color);
      const ink=new Uint8Array(4);blendRouteInk(ink,0,color,255);
      for(const value of [0,245]){
        const photo=Uint8Array.from([value,value,value,255]);
        paintRoute(photo,Uint8Array.from([255]),1,1,ink);
        expect([...photo.slice(0,3)]).toEqual(color);
      }
    }
  });
  it('labels only routes with pixels and paints their line with a contrasting edge',()=>{
    const mask=Uint8Array.from([0,0,0,0,0,255,0,0,0]);
    const output=Uint8Array.from(Array(9).fill([240,240,240,255]).flat());
    expect(routeBottomAnchor(mask,3,3)).toEqual([2,1]);
    paintRoute(output,mask,3,3,[0,0,0]);
    expect([...output.slice(5*4,5*4+3)]).toEqual([0,0,0]);
    expect(routeBottomAnchor(new Uint8Array(9),3,3)).toBeUndefined();
    expect(routeLabelsSvg([{number:2,anchor:[2,1],color:[0,0,0]}],80,80).toString()).toContain('<title>Problem 2</title>');
    expect(routeLabelsSvg([{number:16,anchor:[160,400],color:[255,230,0]}],640,480).toString())
      .toContain('scale(0.16)');
    // A 4,000 px source shown at 320 px now has an 8 px number.
    expect(routeLabelsSvg([{number:16,anchor:[1000,2000],color:[255,230,0]}],4000,3000).toString())
      .toContain('scale(1)');
  });
  it('renders distinct, readable numerals without fonts at normal thumbnail size',async()=>{
    const fingerprints=new Set<string>();
    for(let number=1;number<=10;number++){
      const svg=routeLabelsSvg([{number,anchor:[300,650],color:[0,0,0]}],1200,800);
      expect(svg.toString()).not.toContain('<text');
      const image=await sharp(svg).resize(300,200).ensureAlpha().raw().toBuffer();
      const occupied:Array<number>=[];
      for(let i=0;i<image.length;i+=4)if(image[i+3]!>127)occupied.push(Math.floor(i/4));
      expect(occupied.length).toBeGreaterThan(10);
      const ys=occupied.map(pixel=>Math.floor(pixel/300));
      expect(Math.max(...ys)-Math.min(...ys)+1).toBeGreaterThanOrEqual(7);
      expect(Math.max(...ys)-Math.min(...ys)+1).toBeLessThanOrEqual(9);
      const xs=occupied.map(pixel=>pixel%300);
      // The bottom endpoint is (75,162.5) in this thumbnail. The number
      // remains beside it, with at most a two pixel gap.
      expect(Math.min(...xs)).toBeGreaterThanOrEqual(75);
      expect(Math.min(...xs)).toBeLessThanOrEqual(77);
      fingerprints.add(image.toString('base64'));
    }
    expect(fingerprints.size).toBe(10);
  });
});

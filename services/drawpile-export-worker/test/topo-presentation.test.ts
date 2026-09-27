import {describe,expect,it} from 'vitest';
import {activeRouteNumbers,chooseRouteColor,contrastRatio,paintRoute,routeBottomAnchor,routeLabelsSvg} from '../src/topo-presentation.js';

describe('automatic topo presentation',()=>{
  it('assigns dense visible numbers from immutable stable codes after an archive',()=>{
    const lines=[{lineId:'a',stableCode:'R000001'},{lineId:'b',stableCode:'R000002'},
      {lineId:'c',stableCode:'R000003'}];
    expect(activeRouteNumbers(lines,['c','a']).map(item=>[item.line.lineId,item.number])).toEqual([['a',1],['c',2]]);
    expect(activeRouteNumbers(lines,['a','b','c']).map(item=>item.number)).toEqual([1,2,3]);
  });
  it('changes the route color when its photo background would hide the preferred color',()=>{
    const photo=Uint8Array.from([245,245,245,255,245,245,245,255]);
    const mask=Uint8Array.from([255,255]);
    const color=chooseRouteColor(photo,mask,2,1,[255,255,255]);
    expect(contrastRatio(color,[245,245,245])).toBeGreaterThan(3);
  });
  it('labels only routes with pixels and paints their line with a contrasting edge',()=>{
    const mask=Uint8Array.from([0,0,0,0,0,255,0,0,0]);
    const output=Uint8Array.from(Array(9).fill([240,240,240,255]).flat());
    expect(routeBottomAnchor(mask,3,3)).toEqual([2,1]);
    paintRoute(output,mask,3,3,[0,0,0]);
    expect([...output.slice(5*4,5*4+3)]).toEqual([0,0,0]);
    expect(routeBottomAnchor(new Uint8Array(9),3,3)).toBeUndefined();
    expect(routeLabelsSvg([{number:2,anchor:[2,1],color:[0,0,0]}],80,80).toString()).toContain('>2</text>');
    expect(routeLabelsSvg([{number:16,anchor:[160,400],color:[255,230,0]}],640,480).toString())
      .toContain('font-size="48"');
    // A 4,000 px source shown at 320 px keeps a 24 px number in the preview.
    expect(routeLabelsSvg([{number:16,anchor:[1000,2000],color:[255,230,0]}],4000,3000).toString())
      .toContain('font-size="300"');
  });
});

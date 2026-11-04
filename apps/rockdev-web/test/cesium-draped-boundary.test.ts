import {describe,expect,it} from 'vitest';
import {drapedBoundaryPoints,fillMissingHeights} from '../src/cesium-draped-boundary.js';

describe('draped boundary points',()=>{
  it('keeps every corner and adds points on long edges',()=>{
    const ring=[[-9,38],[-9,38.002],[-9.001,38.002]];
    const points=drapedBoundaryPoints(ring);
    for(const corner of ring)expect(points).toContainEqual(corner);
    expect(points.length).toBeGreaterThan(ring.length);expect(points[0]).toEqual(ring[0]);expect(points.at(-1)).toEqual(ring[2]);
  });
  it('bounds the number of points on a long ring',()=>{
    expect(drapedBoundaryPoints([[-9,38],[-8,38],[-8,39],[-9,39],[-9,38]]).length).toBeLessThan(170);
  });
  it('fills heights not sampled yet from their neighbours',()=>{
    expect(fillMissingHeights([undefined,5,undefined,9,undefined])).toEqual([5,5,5,9,9]);
    expect(fillMissingHeights([undefined,undefined])).toBeUndefined();
  });
  it('adds nothing on a short edge',()=>{
    expect(drapedBoundaryPoints([[-9,38],[-9.0001,38]])).toHaveLength(2);
  });
});

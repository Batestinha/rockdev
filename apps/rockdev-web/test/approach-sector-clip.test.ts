import {describe,it,expect} from 'vitest';
import type {ApproachCoordinate,ApproachPathRecordV3} from '@topomare/rockdev-contracts';
import {clipSegmentAtArrival,sectorPresentedPath} from '../src/approach-sector-clip.js';

const sector='00000000-0000-4000-8000-000000000006',other='00000000-0000-4000-8000-000000000007';
const coordinates:ApproachCoordinate[]=[[-9.002,38.005],[-9.0005,38.005],[-8.998,38.005],[-8.995,38.006]];
const path=(status:'BOUND'|'NEEDS_REVIEW'='BOUND',arrival:ApproachCoordinate=[-8.999,38.005])=>({pathId:'00000000-0000-4000-8000-000000000005',
  segmentIds:['00000000-0000-4000-8000-000000000004'],notes:'',geometryRevision:1,notesRevision:1,characteristicsRevision:1,
  coordinates,distanceMetres:700,characteristics:[],
  sectorBindings:[{sectorId:sector,geometryRevision:1,coordinate:arrival,status}]}) as unknown as ApproachPathRecordV3;

describe('approaches presented for a sector',()=>{
  it('stop at the bound arrival and measure only the presented part',()=>{
    const presented=sectorPresentedPath(path(),sector);
    expect(presented.coordinates).toEqual([coordinates[0],coordinates[1],[-8.999,38.005]]);
    expect(presented.distanceMetres).toBeGreaterThan(200);expect(presented.distanceMetres).toBeLessThan(300);
  });
  it('stay whole for other sectors and for bindings that need review',()=>{
    expect(sectorPresentedPath(path(),other).coordinates).toEqual(coordinates);
    expect(sectorPresentedPath(path('NEEDS_REVIEW'),sector).coordinates).toEqual(coordinates);
  });
  it('trim connector ranges and report when a segment holds the arrival',()=>{
    const clipped=clipSegmentAtArrival(coordinates,[[0,1],[2,3]],[-8.999,38.005]);
    expect(clipped.reached).toBe(true);expect(clipped.ranges).toEqual([[0,1]]);
    expect(clipSegmentAtArrival(coordinates,[[0,1]],[-7,39]).reached).toBe(false);
  });
});

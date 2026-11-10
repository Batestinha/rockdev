import {describe,it,expect} from 'vitest';
import type {ApproachCoordinate,ApproachPathRecordV3} from '@topomare/rockdev-contracts';
import {clipSegmentAtArrival,generatedEnd,sectorPresentedPath,segmentWithoutSpurs} from '../src/approach-sector-clip.js';
import {lineMetres} from '@topomare/rockexplorer/map/approach-clip';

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

// A square sector east of the walk: its west edge at longitude -8.999 (about 88 m per 0.001 degree here).
const outline={type:'Polygon' as const,coordinates:[[[-8.999,38.0],[-8.99,38.0],[-8.99,38.01],[-8.999,38.01],[-8.999,38.0]]]};
const walking=(points:ApproachCoordinate[])=>({...path('NEEDS_REVIEW',points.at(-1)!),coordinates:points}) as ApproachPathRecordV3;

describe('approaches end on the border the map draws',()=>{
  it('keep their authored end, with no connector, when the owner stored no ending',()=>{
    // Ends about 10 m west of the border (user: "no dashed connector"; the owner's stored ending finishes it).
    const short:ApproachCoordinate[]=[[-9.003,38.005],[-9.001,38.005],[-8.99911,38.005]];
    const presented=sectorPresentedPath(walking(short),sector,outline);
    expect(presented.coordinates).toEqual(short);
    expect(presented.distanceMetres).toBeCloseTo(lineMetres(short),3);
  });
  it('draw and measure the stored line of the owner when there is one',()=>{
    const short:ApproachCoordinate[]=[[-9.003,38.005],[-9.001,38.005],[-8.99911,38.005]];
    const stored:[number,number][]=[[-9.003,38.005],[-9.001,38.005],[-8.99911,38.005],[-8.999,38.005]];
    const presented=sectorPresentedPath({...walking(short),presentedCoordinates:stored} as ApproachPathRecordV3,sector,outline);
    expect(presented.coordinates).toEqual(stored);
    expect(presented.distanceMetres).toBeCloseTo(lineMetres(stored),3);
  });
  it('name the generated end only when it is the last segment of the path and generated',()=>{
    const base={...walking([[-9.003,38.005],[-8.999,38.005]]),segmentIds:['a','ext']} as ApproachPathRecordV3;
    const terminal={outcome:'EXTENDED',cut:null,extensionId:'ext',route:'FREE',gapMetres:9,outlineSha256:'x'.repeat(64)};
    expect(generatedEnd({...base,terminal} as ApproachPathRecordV3,[{segmentId:'a'},{segmentId:'ext',generated:true}])).toBe('ext');
    expect(generatedEnd({...base,terminal} as ApproachPathRecordV3,[{segmentId:'a'},{segmentId:'ext',generated:false}])).toBeUndefined();
    expect(generatedEnd(base,[{segmentId:'ext',generated:true}])).toBeUndefined();
  });
  it('stop at the first crossing when they run on into the sector, whatever the stored binding says',()=>{
    const over:ApproachCoordinate[]=[[-9.003,38.005],[-9.0,38.005],[-8.997,38.005],[-8.996,38.006]];
    const presented=sectorPresentedPath(walking(over),sector,outline);
    expect(presented.coordinates.at(-1)![0]).toBeCloseTo(-8.999,9);
    expect(presented.coordinates).toHaveLength(3);
  });
  it('lose a short hook at their end and still start on the parking',()=>{
    // The trail ends, then snapping doubles back 3 m: a hook, not part of the walk.
    const hooked:ApproachCoordinate[]=[[-9.003,38.005],[-9.0005,38.005],[-8.99916,38.005],[-8.9992,38.00502]];
    const presented=sectorPresentedPath(walking(hooked),sector,outline);
    expect(presented.coordinates[0]).toEqual(hooked[0]);
    expect(presented.coordinates).not.toContainEqual(hooked[3]);
  });
  it('keep connector ranges on the vertices a hook-free segment keeps',()=>{
    const hooked:ApproachCoordinate[]=[[-9.003,38.005],[-9.002,38.005],[-9.00102,38.005],[-9.00104,38.00502],[-9.0005,38.006]];
    const trimmed=segmentWithoutSpurs(hooked,[[0,1],[3,4]]);
    expect(trimmed.coordinates).toHaveLength(4);
    expect(trimmed.ranges).toEqual([[0,1],[2,3]]);
  });
});

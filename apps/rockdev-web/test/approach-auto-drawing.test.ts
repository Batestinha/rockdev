import {describe,expect,it} from 'vitest';
import {defaultPathTopology,type PathNetworkSection,type ApproachSection} from '@topomare/rockdev-contracts';
import {acceptFollowedLeg,drawingSource,drawingSummary,rockdevRoute,rockdevVertex} from '../src/approach-auto-drawing.js';

const at='2026-10-19T00:00:00.000Z';
function section(id:string,coordinates:[number,number][],nodes?:string[]):PathNetworkSection{
  const topology=defaultPathTopology(id,coordinates);if(nodes)topology.nodeIds=nodes;
  return {metadata:{schemaVersion:1,segmentId:id,revision:1,classification:'UNVERIFIED',sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:at}],
    evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:{},derivedFrom:[]},coordinates,topology,actorUserId:'00000000-0000-4000-8000-000000000001',createdAt:at,sha256:'a'.repeat(64)};
}
const n=(i:number)=>`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`;
describe('unified drawing',()=>{
  it('accepts a followed leg only when it does not wander',()=>{
    expect(acceptFollowedLeg(100,139)).toBe(true);expect(acceptFollowedLeg(100,251)).toBe(false);
    expect(acceptFollowedLeg(1000,1390)).toBe(true);expect(acceptFollowedLeg(1000,1500)).toBe(false);expect(acceptFollowedLeg(10,150)).toBe(true);
  });
  it('snaps taps to nearby RockDev trail points and routes across a junction',()=>{
    // A main line and a branch sharing node 2 at its middle.
    const main=section(n(901),[[0,0],[0,0.001],[0,0.002]],[n(1),n(2),n(3)]),branch=section(n(902),[[0,0.001],[0.001,0.001]],[n(2),n(4)]);
    expect(rockdevVertex([main,branch],[0.00005,0.00199])).toMatchObject({nodeId:n(3)});expect(rockdevVertex([main],[0.01,0.01])).toBeUndefined();
    const route=rockdevRoute([main,branch],n(1),n(4))!;
    expect(route.map(s=>s.mode==='FREE'&&s.path?.segmentId)).toEqual([n(901),n(902)]);
    expect(route.flatMap(s=>s.coordinates)).toEqual([[0,0],[0,0.001],[0,0.001],[0.001,0.001]]);
    expect(route.every(s=>s.mode==='FREE'&&!!s.traversal)).toBe(true);
    expect(rockdevRoute([main,branch],n(3),n(1))!.flatMap(s=>s.coordinates)).toEqual([[0,0.002],[0,0.001],[0,0]]);
    expect(rockdevRoute([main],n(1),n(99))).toBeUndefined();
  });
  it('labels sections and sums followed and new metres',()=>{
    const free:ApproachSection={mode:'FREE',coordinates:[[0,0],[0,0.001]]},traversed:ApproachSection={mode:'FREE',coordinates:[[0,0.001],[0,0.002]],traversal:{fromNodeId:n(1),toNodeId:n(2)}};
    expect(drawingSource(free)).toBe('NEW');expect(drawingSource(traversed)).toBe('ROCKDEV');
    const summary=drawingSummary([free,traversed],[[0,0.002],[0,0.003]]);
    expect(Math.round(summary.followed)).toBe(111);expect(Math.round(summary.fresh)).toBe(222);
  });
});

import {parseOsmObjectReference} from '../src/OsmObjectEditor.js';
describe('OSM object references',()=>{
  it('reads ids, short forms and openstreetmap.org links, and rejects others',()=>{
    expect(parseOsmObjectReference('https://www.openstreetmap.org/way/123456#map=17')).toEqual({type:'way',id:123456});
    expect(parseOsmObjectReference('node/42')).toEqual({type:'node',id:42});expect(parseOsmObjectReference('n42')).toEqual({type:'node',id:42});
    expect(parseOsmObjectReference('777','node')).toEqual({type:'node',id:777});expect(parseOsmObjectReference('relation/5')).toBeUndefined();
    expect(parseOsmObjectReference('geometry:12:abc')).toBeUndefined();
  });
});

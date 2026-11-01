import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {snapApproach} from '@topomare/rockdev-contracts';
import {runApproachWorker} from '../src/approach-network-worker-core.js';
import {authoringNetworkFixture} from './approach-network-fixture.js';
describe('verified browser authoring worker',()=>{
  it('uses the same pinned pedestrian calculation as server validation and preserves exact endpoint connectors',async()=>{
    const f=authoringNetworkFixture(),anchors:[number,number][]=[[-9.085,38.44505],[-9.084,38.44504]];
    const result=await runApproachWorker({requestId:randomUUID(),network:f.selection.binding,manifest:f.manifest,anchors,radiusMetres:25},
      [{shardId:f.shard.shardId,blob:new Blob([f.bytes])}]);
    const expected=snapApproach([f.shard],anchors,25);
    expect(result.section).toMatchObject({coordinates:expected.coordinates,connectors:expected.connectors,steps:expected.steps});
    expect(result.section.coordinates[0]).toEqual(anchors[0]);expect(result.section.coordinates.at(-1)).toEqual(anchors[1]);
    if(result.section.mode!=='FOLLOW')throw Error('Expected OSM-only match');
    expect(result.section.connectors).toHaveLength(2);
  });
  it('rejects missing coverage, corrupted shards and altered manifests before calculating a path',async()=>{
    const f=authoringNetworkFixture(),input={requestId:randomUUID(),network:f.selection.binding,manifest:f.manifest,
      anchors:f.shard.edges[0]!.coordinates,radiusMetres:25},file={shardId:f.shard.shardId,blob:new Blob([f.bytes])};
    await expect(runApproachWorker(input,[])).rejects.toMatchObject({code:'MISSING_COVERAGE'});
    await expect(runApproachWorker(input,[{...file,blob:new Blob([f.bytes.replace('asphalt','aspholt')])}])).rejects.toThrow(/checksum/);
    await expect(runApproachWorker({...input,manifest:{...f.manifest,createdAt:'2026-09-29T00:00:00Z'}},[file])).rejects.toThrow(/manifest checksum/);
  });
  it('turns points away from mapped paths into new trail and follows the path between points on it',async()=>{
    const f=authoringNetworkFixture(),file={shardId:f.shard.shardId,blob:new Blob([f.bytes])},base={network:f.selection.binding,manifest:f.manifest,radiusMetres:25};
    // ~1 m and ~40 m north of the mapped residential way.
    const on1:[number,number]=[-9.0848,38.44501],off:[number,number]=[-9.0845,38.44536],on2:[number,number]=[-9.0842,38.44501];
    const mixed=await runApproachWorker({...base,requestId:randomUUID(),anchors:[on1,off,on2]},[file]);
    expect(mixed.anchorKinds).toEqual(['SNAP','NEW','SNAP']);
    expect(mixed.sections).toEqual([{mode:'FREE',coordinates:[on1,off,on2]}]);
    const tail=await runApproachWorker({...base,requestId:randomUUID(),anchors:[on1,on2,off]},[file]);
    expect(tail.sections.map(s=>s.mode)).toEqual(['FOLLOW','FREE']);expect(tail.sections[1]).toEqual({mode:'FREE',coordinates:[on2,off]});
    expect(tail.section.coordinates[0]).toEqual(on1);expect(tail.section.coordinates.at(-1)).toEqual(off);
    // An explicit choice wins: forcing the far point to snap reports it as out of reach, forcing a near one makes new trail.
    await expect(runApproachWorker({...base,requestId:randomUUID(),anchors:[on1,off,on2],anchorModes:['AUTO','SNAP','AUTO']},[file])).rejects.toMatchObject({code:'NO_EDGE_WITHIN_RADIUS',anchorIndex:1});
    const forced=await runApproachWorker({...base,requestId:randomUUID(),anchors:[on1,on2],anchorModes:['AUTO','NEW']},[file]);
    expect(forced.anchorKinds).toEqual(['SNAP','NEW']);expect(forced.sections).toEqual([{mode:'FREE',coordinates:[on1,on2]}]);
  });
  it('draws a link from each snapped point to where it joins the path',async()=>{
    const f=authoringNetworkFixture(),anchors:[number,number][]=[[-9.085,38.44505],[-9.084,38.44504]];
    const result=await runApproachWorker({requestId:randomUUID(),network:f.selection.binding,manifest:f.manifest,anchors,radiusMetres:25},[{shardId:f.shard.shardId,blob:new Blob([f.bytes])}]);
    expect(result.anchorKinds).toEqual(['SNAP','SNAP']);expect(result.snapLinks).toHaveLength(2);expect(result.snapLinks![0]![0]).toEqual(anchors[0]);
  });
});


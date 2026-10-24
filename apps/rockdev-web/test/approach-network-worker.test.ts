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
});

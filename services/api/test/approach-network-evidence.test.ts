import {readFileSync} from 'node:fs';
import {describe,it,expect,vi} from 'vitest';
import {ApproachNetworkShardSchema,ApproachFollowSectionSchema,canonicalJson,snapApproach} from '@topomare/rockdev-contracts';
import {ApproachNetworkService,sameApproachSnapEvidence} from '../src/rockdev/approach-network-service.js';
import type {DatabasePool} from '../src/database.js';

const fixture=JSON.parse(readFileSync(new URL('./fixtures/approach-browser-roundoff.json',import.meta.url),'utf8'));
const shard=ApproachNetworkShardSchema.parse(fixture.input.shard);
const section=ApproachFollowSectionSchema.parse({mode:'FOLLOW',network:{releaseId:shard.releaseId,manifestSha256:'a'.repeat(64)},
  anchors:fixture.input.anchors,radiusMetres:25,coordinates:fixture.browser.coordinates,steps:fixture.browser.steps,connectors:fixture.browser.connectors});
const expected=snapApproach([shard],section.anchors,section.radiusMetres);

describe('Follow evidence from different JavaScript engines',()=>{
  it('accepts the real Firefox rounding difference without changing saved geometry',async()=>{
    expect(canonicalJson(expected.steps)).not.toEqual(canonicalJson(section.steps));
    const service=new ApproachNetworkService({} as DatabasePool,'/fixture');
    const snap=vi.spyOn(service,'snap').mockResolvedValue(expected),before=structuredClone(section);
    await expect(service.validate(section)).resolves.toBeUndefined();
    expect(snap).toHaveBeenCalledWith(section.network,section.anchors,25,undefined);
    expect(section).toEqual(before);
  });
  it('allows only microscopic interpolation noise',()=>{
    const tiny=structuredClone(section);tiny.coordinates[1]![0]+=1e-12;
    tiny.connectors[0]!.coordinates[1]![0]+=1e-12;
    expect(sameApproachSnapEvidence(expected,tiny)).toBe(true);
  });
  it.each(['edge','direction','fraction','vertex','endpoint','connector','count'] as const)('rejects changed %s evidence',kind=>{
    const altered=structuredClone(section);
    if(kind==='edge')altered.steps[0]!.edgeId='another-edge';
    if(kind==='direction'){
      const step=altered.steps[0]!;[step.fromFraction,step.toFraction]=[step.toFraction,step.fromFraction];
    }
    if(kind==='fraction')altered.steps[0]!.fromFraction+=1e-7;
    if(kind==='vertex')altered.coordinates[1]![0]+=1e-7;
    if(kind==='endpoint')altered.coordinates[0]![0]+=1e-12;
    if(kind==='connector')altered.connectors.pop();
    if(kind==='count')altered.coordinates.splice(1,1);
    expect(sameApproachSnapEvidence(expected,altered)).toBe(false);
  });
  it('gives an actionable error for a genuine mismatch',async()=>{
    const service=new ApproachNetworkService({} as DatabasePool,'/fixture');vi.spyOn(service,'snap').mockResolvedValue(expected);
    const altered=structuredClone(section);altered.steps[0]!.edgeId='another-edge';
    await expect(service.validate(altered)).rejects.toThrow('Preview and commit the Follow section again before saving');
  });
});

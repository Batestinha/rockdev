import {createHash,randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import {parseMap3DBaselineImport,MAP_3D_BASELINE_OPERATOR} from '../src/rockdev/map-3d-baseline-import.js';
const baseline=(provider:'cesium-ion'|'google-maps')=>({requestId:randomUUID(),provider,scope:'test-only-provider',
  periodStart:'2026-10-01T00:00:00Z',periodEnd:'2026-11-01T00:00:00Z',timeZone:'UTC',
  monthlyLimit:provider==='cesium-ion'?1000:5000,reportedUsage:53,reportCutoff:'2026-10-01T00:00:00Z',
  unreportedExternalUsage:0,provenance:'Owned fixture, no provider calls',includesHistoricalRockdevUsage:true});
const parse=(input:unknown)=>{const bytes=Buffer.from(JSON.stringify(input));return parseMap3DBaselineImport(bytes,createHash('sha256').update(bytes).digest('hex'));};
describe('root-only map budget import contract',()=>{
  it('binds exact input to a non-human audit subject and retains conservative usage',()=>{
    const result=parse({schemaVersion:1,baselines:[baseline('cesium-ion'),baseline('google-maps')]});
    expect(result).toHaveLength(2);expect(result[0]).toMatchObject({reportedUsage:53,includesHistoricalRockdevUsage:true});
    for(const row of result)expect(row.provenance).toContain(MAP_3D_BASELINE_OPERATOR);
  });
  it('rejects changed digest, large input, duplicate providers and requests',()=>{
    expect(()=>parseMap3DBaselineImport(Buffer.from('{}'),'0'.repeat(64))).toThrow();
    const large=Buffer.alloc(16385);expect(()=>parseMap3DBaselineImport(large,createHash('sha256').update(large).digest('hex'))).toThrow();
    const ion=baseline('cesium-ion');expect(()=>parse({schemaVersion:1,baselines:[ion,ion]})).toThrow();
    expect(()=>parse({schemaVersion:1,baselines:[ion,{...baseline('google-maps'),requestId:ion.requestId}]})).toThrow();
  });
  it('cannot choose a human actor, add a secret or increase free allowance',()=>{
    const baselines=[baseline('cesium-ion'),baseline('google-maps')];
    expect(()=>parse({schemaVersion:1,actorId:randomUUID(),baselines})).toThrow();
    expect(()=>parse({schemaVersion:1,baselines:[{...baselines[0],accessToken:'forbidden'},baselines[1]]})).toThrow();
    expect(()=>parse({schemaVersion:1,baselines:[{...baselines[0],monthlyLimit:1001},baselines[1]]})).toThrow();
  });
});

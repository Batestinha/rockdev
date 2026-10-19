import {describe,expect,it} from 'vitest';
import {receiverStatus} from '../src/rockdev/catalog-projection-cutover.js';

const sourceId='4eb9a5da-7169-4b06-ae62-5e7d89dfc327';
describe('RockDB projection status client',()=>{
  it('scopes the status request to the producer source, as RockDB requires',async()=>{
    const urls:string[]=[];
    const fetch=(async(url:URL|string)=>{urls.push(String(url));return new Response(JSON.stringify({schemaVersion:1,contract:'rockdb.projection-status.v1',sourceId,
      acceptedContract:'rockdev.catalog-projection.v2',cutover:null,head:null}),{status:200});}) as typeof globalThis.fetch;
    const status=await receiverStatus({origin:'https://rockdb.example.test/api',token:'t'.repeat(40),fetch},sourceId);
    expect(urls).toEqual([`https://rockdb.example.test/api/v1/rockdev-projections/status?sourceId=${sourceId}`]);
    expect(status.sourceId).toBe(sourceId);
  });
  it('refuses a malformed source id before calling RockDB',async()=>{
    await expect(receiverStatus({origin:'https://rockdb.example.test/api',token:'t'.repeat(40),fetch:(()=>{throw Error('called');}) as never},'not-a-uuid')).rejects.toThrow();
  });
});

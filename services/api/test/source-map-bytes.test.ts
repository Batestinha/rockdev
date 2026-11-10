import {createHash} from 'node:crypto';
import {describe,expect,it,vi} from 'vitest';
import {SourceMapUnavailableError,sourceMapBytes} from '../src/rockdev/source-map-bytes.js';

const image=Buffer.from('jpeg bytes'),sha=createHash('sha256').update(image).digest('hex');
const serve=(status:number,body:Buffer=image)=>vi.fn<typeof fetch>(async()=>new Response(body,{status,headers:{'content-type':'image/jpeg'}}));

describe('original guide map bytes from RockDB',()=>{
  it('asks RockDB under the projection token and returns bytes that match their digest',async()=>{
    const fetcher=serve(200);
    expect(await sourceMapBytes('http://rockdb','token',fetcher)('asset-1',sha)).toEqual(image);
    expect(String(fetcher.mock.calls[0]![0])).toBe(`http://rockdb/v1/rockdev-projections/source-maps/asset-1/${sha}`);
    expect((fetcher.mock.calls[0]![1]!.headers as Record<string,string>).authorization).toBe('Bearer token');
  });
  it('is unavailable for an unknown map, and refuses bytes that do not match or a malformed request',async()=>{
    expect(await sourceMapBytes('http://rockdb','token',serve(404))('asset-1',sha)).toBeUndefined();
    await expect(sourceMapBytes('http://rockdb','token',serve(200,Buffer.from('other')))('asset-1',sha)).rejects.toBeInstanceOf(SourceMapUnavailableError);
    await expect(sourceMapBytes('http://rockdb','token',serve(429))('asset-1',sha)).rejects.toBeInstanceOf(SourceMapUnavailableError);
    const fetcher=serve(200);
    expect(await sourceMapBytes('http://rockdb','token',fetcher)('../x',sha)).toBeUndefined();
    expect(fetcher).not.toHaveBeenCalled();
  });
});

import {describe,expect,it,vi} from 'vitest';
import {HttpPlatformActorLabels} from '../src/platform-actor-labels.js';

const id='018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a';
describe('Platform actor labels client',()=>{
  it('calls only the bounded service endpoint and validates the answer',async()=>{
    const fetcher=vi.fn(async()=>new Response(JSON.stringify({labels:[{id,displayName:'Ana'}]}),
      {status:200,headers:{'content-type':'application/json'}}));
    const client=new HttpPlatformActorLabels('https://platform.test.invalid',async()=>('a'.repeat(40)),5000,fetcher as typeof fetch);
    expect(await client.lookup([id])).toEqual([{id,displayName:'Ana'}]);
    expect(fetcher).toHaveBeenCalledWith('https://platform.test.invalid/platform-api/internal/v1/rockdev/actor-labels',
      expect.objectContaining({method:'POST',body:JSON.stringify({ids:[id]})}));
  });
  it('rejects an unrequested identity in the response',async()=>{
    const other='018fd3dd-7f55-7c33-b2c7-66c6f7f14d2b';
    const fetcher=vi.fn(async()=>new Response(JSON.stringify({labels:[{id:other,displayName:'Other'}]}),
      {status:200,headers:{'content-type':'application/json'}}));
    const client=new HttpPlatformActorLabels('https://platform.test.invalid',async()=>('a'.repeat(40)),5000,fetcher as typeof fetch);
    await expect(client.lookup([id])).rejects.toThrow('unrequested');
  });
  it('accepts a full valid batch of long display names',async()=>{
    const ids=Array.from({length:100},(_,n)=>`00000000-0000-4000-8000-${String(n+1).padStart(12,'0')}`);
    const labels=ids.map(id=>({id,displayName:'Á'.repeat(240)}));
    const fetcher=vi.fn(async()=>new Response(JSON.stringify({labels}),
      {headers:{'content-type':'application/json'}}));
    const client=new HttpPlatformActorLabels('https://platform.test.invalid',async()=>('a'.repeat(40)),5000,fetcher as typeof fetch);
    expect(await client.lookup(ids)).toEqual(labels);
  });
  it('stops reading an oversized chunked response',async()=>{
    let canceled=false;
    const stream=new ReadableStream<Uint8Array>({
      pull(controller){controller.enqueue(new Uint8Array(300_000));},
      cancel(){canceled=true;},
    });
    const fetcher=vi.fn(async()=>new Response(stream,{headers:{'content-type':'application/json'}}));
    const client=new HttpPlatformActorLabels('https://platform.test.invalid',async()=>('a'.repeat(40)),5000,fetcher as typeof fetch);
    await expect(client.lookup([id])).rejects.toThrow('too large');
    expect(canceled).toBe(true);
  });
});

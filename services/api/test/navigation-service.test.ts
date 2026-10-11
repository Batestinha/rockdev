import {describe,expect,it,vi} from 'vitest';
import {NavigationService} from '../src/rockdev/navigation-service.js';
import {rectangle} from '@topomare/rockdev-contracts';
const input={origin:[-9.1,38.4],destination:[-9.09,38.41],mode:'walking',language:'pt-PT'};
describe('Valhalla boundary',()=>{
  it('rejects either endpoint outside the published territory before contacting the engine',async()=>{
    const request=vi.fn(),service=new NavigationService('http://valhalla:8002',request,rectangle([-10,37,-6,42]));
    for(const endpoint of ['origin','destination'])await expect(service.route({...input,[endpoint]:[2,48]}))
      .rejects.toMatchObject({status:422,code:'outside_routing_coverage'});
    expect(request).not.toHaveBeenCalled();
  });
  it('uses one configured origin and fixes the outdoor walking limit and response format',async()=>{
    const request=vi.fn(async()=>new Response(JSON.stringify({code:'Ok',routes:[{geometry:'abcd',distance:100,duration:80,legs:[]}]})));
    const service=new NavigationService('http://valhalla:8002',request);
    await service.route(input);
    const [url,options]=request.mock.calls[0] as unknown as [URL,RequestInit];
    expect(url.href).toBe('http://valhalla:8002/route');expect(options.redirect).toBe('error');
    expect(JSON.parse(String(options.body))).toMatchObject({costing:'pedestrian',costing_options:{pedestrian:{max_hiking_difficulty:1}},
      format:'osrm',shape_format:'polyline6',banner_instructions:true,voice_instructions:true});
    await expect(service.route({...input,endpoint:'http://localhost/'})).rejects.toThrow();expect(request).toHaveBeenCalledTimes(1);
  });
  it('bounds upstream bodies and rejects errors or invalid JSON without exposing internals',async()=>{
    for(const response of [new Response('not json'),new Response('{}'),new Response(new Uint8Array(4*1024**2+1)),new Response('{}',{status:400})]){
      await expect(new NavigationService('http://valhalla:8002',async()=>response).route(input)).rejects.toMatchObject({status:expect.any(Number)});
    }
  });
  it('caps concurrent engine work and releases capacity after failures',async()=>{
    let release!:()=>void;const pending=new Promise<void>(r=>{release=r;});
    const service=new NavigationService('http://valhalla:8002',async()=>{await pending;return new Response('{}');});
    const active=Array.from({length:4},()=>service.route(input).catch(()=>undefined));
    await expect(service.route(input)).rejects.toMatchObject({status:429});release();await Promise.all(active);
    await expect(service.route(input)).rejects.not.toMatchObject({status:429});
  });
});

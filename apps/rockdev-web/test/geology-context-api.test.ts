import {expect,it,vi} from 'vitest';
import {loadGeologyContext} from '../src/geology-context-api.js';
vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:vi.fn()}));

it('loads and validates the mapped point context',async()=>{
  const fetcher=vi.fn(async(_url:string,_init?:RequestInit)=>new Response(JSON.stringify({schemaVersion:5,contract:'topomare.rockdev.geology-context.v5',
    observedAt:'2026-09-24T12:00:00Z',source:'LNEG OGC API',
    samples:[{coordinate:[-9.1,38.4],status:'MISSING',selectedScale:null,units:[],maps:[]}]}),{status:200}));
  const result=await loadGeologyContext([[-9.1,38.4]],undefined,fetcher);
  expect(result.samples[0]?.status).toBe('MISSING');
  expect(fetcher).toHaveBeenCalledOnce();
  expect(fetcher.mock.calls[0]?.[0]).toBe('/v5/rockdev/geology/context');
});

import {expect,it,vi} from 'vitest';
import {loadGeologyContext} from '../src/geology-context-api.js';

it('loads and validates the mapped point context',async()=>{
  const fetcher=vi.fn(async()=>new Response(JSON.stringify({schemaVersion:1,contract:'topomare.rockdev.geology-context.v1',
    samples:[{coordinate:[-9.1,38.4],status:'MISSING',degradedFallback:false,boundaryUncertain:false,units:[]}]}),{status:200}));
  const result=await loadGeologyContext([[-9.1,38.4]],undefined,fetcher);
  expect(result.samples[0]?.status).toBe('MISSING');
  expect(fetcher).toHaveBeenCalledOnce();
});

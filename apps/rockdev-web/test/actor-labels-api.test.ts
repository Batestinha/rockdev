import {describe,expect,it,vi} from 'vitest';
import {loadActorLabels} from '../src/actor-labels-api.js';

const id='018fd3dd-7f55-7c33-b2c7-66c6f7f14d2a';
describe('actor label API',()=>{
  it('requests only visible actor IDs',async()=>{
    const request=vi.fn(async()=>new Response(JSON.stringify({labels:[{id,displayName:'Ana'}]}),{status:200}));
    expect(await loadActorLabels([id],undefined,request)).toEqual(new Map([[id,'Ana']]));
    expect(request).toHaveBeenCalledWith('/v4/rockdev/actors/labels',expect.objectContaining({method:'POST',body:JSON.stringify({ids:[id]})}));
  });
});

import {afterEach,describe,expect,it,vi} from 'vitest';
import {createServer} from '../src/server.js';
import {RockdevGroupingPolicyService} from '../src/rockdev/grouping-policy-service.js';
afterEach(()=>vi.restoreAllMocks());
describe('geographic grouping policy HTTP boundary',()=>{
  it('uses a live administrator grant and browser CSRF evidence for preview and apply',async()=>{
    const actor={topomareUserId:'05dfbe71-f768-49fa-b77a-acfa39d8e420'};
    const access={runAuthorized:vi.fn(async(_input,operation)=>operation(actor))};
    const preview=vi.spyOn(RockdevGroupingPolicyService.prototype,'preview').mockResolvedValue({} as never);
    const apply=vi.spyOn(RockdevGroupingPolicyService.prototype,'apply').mockResolvedValue({} as never);
    const read=vi.spyOn(RockdevGroupingPolicyService.prototype,'read').mockResolvedValue({} as never);
    const server=createServer({pool:{} as never,access:access as never,catalogProposals:{} as never,
      catalogEvidenceToken:'test-catalog-token',logger:false,featureFlags:{spatialEpoch:true}});
    try{
      for(const path of ['/v1/rockdev/grouping-policy/preview','/v1/rockdev/grouping-policy']){
        expect((await server.inject({method:'POST',url:path,payload:{}})).statusCode).toBe(401);
        expect((await server.inject({method:'POST',url:path,headers:{host:'rockdev.topomare.de',cookie:'platform_session=test'},payload:{}})).statusCode).toBe(403);
        expect(preview).not.toHaveBeenCalled();expect(apply).not.toHaveBeenCalled();
        const response=await server.inject({method:'POST',url:path,headers:{host:'rockdev.topomare.de',cookie:'platform_session=test',
          origin:'https://rockdev.topomare.de','x-topomare-csrf':'test'},payload:{}});
        expect(response.statusCode).toBe(200);
        expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({permissionKey:'rockdev.admin',method:'POST',path});
        preview.mockClear();apply.mockClear();
      }
      expect((await server.inject({method:'GET',url:'/v1/rockdev/grouping-policy',headers:{cookie:'platform_session=test'}})).statusCode).toBe(200);
      expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({permissionKey:'rockdev.view'});expect(read).toHaveBeenCalledOnce();
    }finally{await server.close();}
  });
  it('refuses regrouping when the spatial epoch is disabled',async()=>{
    const actor={topomareUserId:'05dfbe71-f768-49fa-b77a-acfa39d8e420'};
    const access={runAuthorized:vi.fn(async(_input,operation)=>operation(actor))};
    const preview=vi.spyOn(RockdevGroupingPolicyService.prototype,'preview');
    const apply=vi.spyOn(RockdevGroupingPolicyService.prototype,'apply');
    const server=createServer({pool:{} as never,access:access as never,catalogProposals:{} as never,
      catalogEvidenceToken:'test-catalog-token',logger:false,featureFlags:{spatialEpoch:false}});
    try{
      for(const path of ['/v1/rockdev/grouping-policy/preview','/v1/rockdev/grouping-policy']){
        const response=await server.inject({method:'POST',url:path,headers:{host:'rockdev.topomare.de',cookie:'platform_session=test',
          origin:'https://rockdev.topomare.de','x-topomare-csrf':'test'},payload:{}});
        expect(response.statusCode).toBe(503);expect(response.json()).toEqual({error:'spatial_epoch_disabled'});
      }
      expect(preview).not.toHaveBeenCalled();expect(apply).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
});

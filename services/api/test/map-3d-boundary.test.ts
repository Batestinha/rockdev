import {afterEach,describe,it,expect,vi} from 'vitest';
import {createServer} from '../src/server.js';
import {Map3DRuntimeService} from '../src/rockdev/map-3d-runtime-service.js';
import {Map3DBudgetError,Map3DBudgetService} from '../src/rockdev/map-3d-budget-service.js';
afterEach(()=>vi.restoreAllMocks());
describe('combined v2 map admission authority',()=>{
  it('authorizes every mutation, requires CSRF, reserves admin authority for baselines/tests/development',async()=>{
    const start=vi.spyOn(Map3DRuntimeService.prototype,'start').mockResolvedValue({} as never);
    const baseline=vi.spyOn(Map3DBudgetService.prototype,'baseline').mockResolvedValue({} as never);
    const development=vi.spyOn(Map3DBudgetService.prototype,'createDevelopmentSession').mockResolvedValue({developmentSessionId:crypto.randomUUID()});
    const actor={topomareUserId:crypto.randomUUID(),credentialKind:'BROWSER_SESSION'},access={runAuthorized:vi.fn(async(_input,operation)=>operation(actor))};
    const server=createServer({pool:{} as never,access:access as never,providerAccounts:{} as never,
      catalogProposals:{} as never,catalogEvidenceToken:'test-token',logger:false});
    const path='/v2/rockdev/maps/3d/',headers={host:'rockdev.topomare.de',cookie:'platform_session=test'},
      csrf={...headers,origin:'https://rockdev.topomare.de','x-topomare-csrf':'fixture'};
    try{
      expect((await server.inject({method:'POST',url:path+'starts',payload:{}})).statusCode).toBe(401);
      expect((await server.inject({method:'POST',url:path+'starts',headers,payload:{}})).statusCode).toBe(403);
      expect(start).not.toHaveBeenCalled();
      for(const route of ['starts','tests','baselines','development-sessions']){
        const response=await server.inject({method:'POST',url:path+route,headers:csrf,payload:{}});
        expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toContain('no-store');
        expect(response.headers['referrer-policy']).toBe('no-referrer');
        expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({permissionKey:route==='starts'?'rockdev.view':'rockdev.admin'});
      }
      expect(start).toHaveBeenLastCalledWith(actor,{},true);expect(baseline).toHaveBeenCalledOnce();expect(development).toHaveBeenCalledOnce();
      start.mockRejectedValueOnce(new Map3DBudgetError('budget_unverified',428));
      expect((await server.inject({method:'POST',url:path+'starts',headers:csrf,payload:{}})).statusCode).toBe(428);
      start.mockRejectedValueOnce(new Error('secret-provider-token'));
      const failed=await server.inject({method:'POST',url:path+'starts',headers:csrf,payload:{}});
      expect(failed.statusCode).toBe(503);expect(failed.body).not.toContain('secret-provider-token');
      for(const route of ['google-3d/starts','google-3d/tests','cesium-3d/starts','cesium-3d/tests','google-3d/loads']){
        const response=await server.inject({method:'POST',url:'/v1/rockdev/maps/'+route,headers:csrf,payload:{}});
        expect(response.statusCode).toBe(426);expect(response.json().error).toBe('map_3d_upgrade_required');
      }
    }finally{await server.close();}
  });
});

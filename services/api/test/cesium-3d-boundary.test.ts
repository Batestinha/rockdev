import {afterEach,describe,it,expect,vi} from 'vitest';
import {createServer} from '../src/server.js';
import {Cesium3DRuntimeService,CesiumRuntimeError} from '../src/rockdev/cesium-3d-runtime-service.js';
afterEach(()=>vi.restoreAllMocks());
describe('Cesium 3D HTTP boundary',()=>{
  it('keeps starts authenticated, CSRF protected, no-store and administrator tests separate',async()=>{
    const configuration=vi.spyOn(Cesium3DRuntimeService.prototype,'configuration').mockResolvedValue({selectionRevision:1,available:true,allowance:{allowed:true}});
    const start=vi.spyOn(Cesium3DRuntimeService.prototype,'start').mockResolvedValue({attemptId:crypto.randomUUID(),accountId:crypto.randomUUID(),
      credentialVersion:1,selectionRevision:1,label:'fixture',expiresAt:new Date().toISOString(),failure:'INVALID'});
    const actor={topomareUserId:'00000000-0000-4000-8000-000000000001'};
    const access={runAuthorized:vi.fn(async(_input,operation)=>operation(actor))};
    const server=createServer({pool:{} as never,access:access as never,providerAccounts:{} as never,
      catalogProposals:{} as never,catalogEvidenceToken:'test-token',logger:false,
      featureFlags:{spatialEpoch:false,dgtAcquisition:false,discovery:false,cesium3D:true}});
    const path='/v1/rockdev/maps/cesium-3d',headers={host:'rockdev.topomare.de',cookie:'platform_session=test'},
      csrf={...headers,origin:'https://rockdev.topomare.de','x-topomare-csrf':'test'};
    try{
      expect((await server.inject({method:'GET',url:path+'/configuration'})).statusCode).toBe(401);
      expect(configuration).not.toHaveBeenCalled();
      const config=await server.inject({method:'GET',url:path+'/configuration',headers});
      expect(config.statusCode).toBe(200);expect(config.headers['cache-control']).toContain('no-store');
      expect(config.headers['referrer-policy']).toBe('no-referrer');
      expect((await server.inject({method:'POST',url:path+'/starts',headers,payload:{}})).statusCode).toBe(403);
      expect(start).not.toHaveBeenCalled();
      expect((await server.inject({method:'POST',url:path+'/starts',headers:csrf,payload:{}})).statusCode).toBe(200);
      expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({permissionKey:'rockdev.view'});
      expect((await server.inject({method:'POST',url:path+'/tests',headers:csrf,payload:{}})).statusCode).toBe(200);
      expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({permissionKey:'rockdev.admin'});
      expect(start).toHaveBeenLastCalledWith(actor.topomareUserId,{},true);
      start.mockRejectedValueOnce(new CesiumRuntimeError('limit_reached',{allowed:false,period:'MONTH',resetsAt:'2030-01-01T00:00:00.000Z'}));
      const denied=await server.inject({method:'POST',url:path+'/starts',headers:csrf,payload:{}});
      expect(denied.statusCode).toBe(429);expect(denied.json().error).toBe('cesium_3d_limit_reached');
      start.mockRejectedValueOnce(Error('secret upstream URL or token'));
      const failed=await server.inject({method:'POST',url:path+'/starts',headers:csrf,payload:{}});
      expect(failed.statusCode).toBe(503);expect(failed.body).not.toContain('secret');
    }finally{await server.close();}
  });
  it('fails closed until explicitly enabled',async()=>{
    const actor={topomareUserId:'00000000-0000-4000-8000-000000000001'},providers={list:vi.fn()};
    const server=createServer({pool:{} as never,access:{runAuthorized:async(_input:unknown,operation:(a:typeof actor)=>unknown)=>operation(actor)} as never,
      providerAccounts:providers as never,catalogProposals:{} as never,catalogEvidenceToken:'test-token',logger:false});
    try{
      expect((await server.inject({method:'GET',url:'/v1/rockdev/maps/cesium-3d/configuration',
        headers:{host:'rockdev.topomare.de',cookie:'platform_session=test'}})).statusCode).toBe(503);
      expect(providers.list).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
});

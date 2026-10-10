import {afterEach,describe,expect,it,vi} from 'vitest';
import {AccessService} from '../src/access-service.js';
import {PlatformRockdevAuthorizationError} from '../src/platform-rockdev-authorization-provider.js';
import {RockdevMapAppearanceService,RockdevMapAppearanceError} from '../src/rockdev/map-appearance-service.js';
import {createServer} from '../src/server.js';
const actor={topomareUserId:'018fd3dd-7f55-7c33-b2c7-66c6f7f14d01',displayName:'Fixture',
  credentialKind:'BEARER' as const,providerDecisionId:'018fd3dd-7f55-7c33-b2c7-66c6f7f14d02',providerDecisionSha256:'a'.repeat(64)};
const path='/v1/rockdev/map-appearance';
afterEach(()=>vi.restoreAllMocks());
describe('shared map appearance HTTP authority',()=>{
  it.each(['viewer','admin','denied'] as const)('allows %s only its exact read/write permissions',async role=>{
    const authorize=vi.fn(async input=>{
      if(role==='denied'||role!=='admin'&&input.permissionKey==='rockdev.admin')throw new PlatformRockdevAuthorizationError('denied','Not an administrator','DEFAULT_DENY');
      return actor;
    });
    const read=vi.spyOn(RockdevMapAppearanceService.prototype,'read').mockResolvedValue({revision:1} as never);
    const update=vi.spyOn(RockdevMapAppearanceService.prototype,'update').mockResolvedValue({revision:2} as never);
    const server=createServer({pool:{} as never,access:new AccessService({authorize}),catalogProposals:{} as never,catalogEvidenceToken:'fixture-only',logger:false});
    try{
      const response=await server.inject({method:'GET',url:path,headers:{authorization:'Bearer fixture'}});
      expect(response.statusCode).toBe(role==='denied'?403:200);
      expect(authorize.mock.calls.at(-1)![0]).toMatchObject({method:'GET',path,permissionKey:'rockdev.view'});
      expect(read).toHaveBeenCalledTimes(role==='denied'?0:1);
      const write=await server.inject({method:'POST',url:path,headers:{authorization:'Bearer fixture'},payload:{}});
      expect(write.statusCode).toBe(role==='admin'?200:403);
      expect(authorize.mock.calls.at(-1)![0]).toMatchObject({method:'POST',path,permissionKey:'rockdev.admin'});
      expect(update).toHaveBeenCalledTimes(role==='admin'?1:0);
      if(role==='admin'){expect(update).toHaveBeenCalledWith(actor.topomareUserId,{});expect(write.headers['cache-control']).toBe('private, no-store');}
    }finally{await server.close();}
  });
  it('enforces browser CSRF before updating and reports concurrent edits as conflicts',async()=>{
    const update=vi.spyOn(RockdevMapAppearanceService.prototype,'update').mockRejectedValue(new RockdevMapAppearanceError('revision_conflict','Container colors changed; reload before saving'));
    const access={runAuthorized:vi.fn(async(_input,operation)=>operation(actor))};
    const server=createServer({pool:{} as never,access:access as never,catalogProposals:{} as never,catalogEvidenceToken:'fixture-only',logger:false});
    try{
      expect((await server.inject({method:'POST',url:path,payload:{}})).statusCode).toBe(401);
      const headers={host:'rockdev.topomare.de',cookie:'platform_session=fixture'};
      expect((await server.inject({method:'POST',url:path,headers,payload:{}})).statusCode).toBe(403);expect(update).not.toHaveBeenCalled();
      const response=await server.inject({method:'POST',url:path,headers:{...headers,origin:'https://rockdev.topomare.de','x-topomare-csrf':'fixture'},payload:{}});
      expect(response.statusCode).toBe(409);expect(response.json().error).toBe('revision_conflict');
    }finally{await server.close();}
  });
});

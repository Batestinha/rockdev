import {describe,expect,it,vi} from 'vitest';
import {AccessService} from '../src/access-service.js';
import {createServer} from '../src/server.js';
import {PlatformRockdevAuthorizationError,type RockdevAuthorizationInput} from '../src/platform-rockdev-authorization-provider.js';

const userId='77777777-7777-4777-8777-777777777777';
const actor={topomareUserId:userId,displayName:'Fixture user',credentialKind:'BROWSER_SESSION' as const,
  providerDecisionId:'88888888-8888-4888-8888-888888888888',providerDecisionSha256:'a'.repeat(64)};

describe('OSM capabilities through the request-scoped authorization service',()=>{
  it.each([
    {name:'designated curator',permissions:['rockdev.osm.review','rockdev.osm.publish'],canReview:true,canPublish:true},
    {name:'ordinary administrator',permissions:[],canReview:false,canPublish:false},
    {name:'review permission only',permissions:['rockdev.osm.review'],canReview:true,canPublish:false},
  ])('reflects current Platform decisions for $name',async test=>{
    const authorize=vi.fn(async(input:RockdevAuthorizationInput)=>{
      if(input.permissionKey!=='rockdev.view'&&!test.permissions.includes(input.permissionKey))
        throw new PlatformRockdevAuthorizationError('denied','Fixture permission denied','DEFAULT_DENY');
      return actor;
    });
    const pool={query:vi.fn()},server=createServer({pool:pool as never,access:new AccessService({authorize}),
      catalogProposals:{} as never,osm:{origin:'https://master.apis.dev.openstreetmap.org',publishingEnabled:true}});
    try{
      const response=await server.inject({method:'GET',url:'/v1/rockdev/osm/capabilities',headers:{cookie:'platform_session=synthetic-machine-session'}});
      expect(response.statusCode).toBe(200);expect(response.json()).toEqual({canReview:test.canReview,canPublish:test.canPublish,
        origin:'https://master.apis.dev.openstreetmap.org',publishingEnabled:true});
      expect(authorize.mock.calls.map(([input])=>input.permissionKey)).toEqual(['rockdev.view','rockdev.osm.review','rockdev.osm.publish']);
      for(const [input] of authorize.mock.calls)expect(input).toMatchObject({method:'GET',path:'/v1/rockdev/osm/capabilities',credential:{kind:'BROWSER_SESSION'}});
      expect(pool.query).not.toHaveBeenCalled();expect(response.headers['cache-control']).toBe('no-store');
    }finally{await server.close();}
  });

  it('reports an authorization-provider outage instead of hiding curator controls as a permission denial',async()=>{
    const authorize=vi.fn(async(input:RockdevAuthorizationInput)=>{
      if(input.permissionKey!=='rockdev.view')throw new PlatformRockdevAuthorizationError('provider_unavailable','Fixture unavailable');
      return actor;
    });
    const server=createServer({pool:{} as never,access:new AccessService({authorize}),catalogProposals:{} as never});
    try{
      const response=await server.inject({method:'GET',url:'/v1/rockdev/osm/capabilities',headers:{cookie:'platform_session=synthetic-machine-session'}});
      expect(response.statusCode).toBe(503);expect(response.json()).toEqual({error:'provider_unavailable'});
    }finally{await server.close();}
  });
});

import {describe, expect, it, vi} from 'vitest';
import {AccessService} from '../src/access-service.js';
import {createServer} from '../src/server.js';
import {PlatformRockdevAuthorizationError, type RockdevAuthorizationInput} from '../src/platform-rockdev-authorization-provider.js';
import {canReconcileUpload} from '../src/rockdev/osm-publishing-account.js';
import {osmPublicPayload} from '../src/rockdev/osm-public-payload.js';
import {parseSharedOsmStatus,parseSharedOsmLease} from '../src/platform-osm.js';

const users=['77777777-7777-4777-8777-777777777777','88888888-8888-4888-8888-888888888888'];
describe('shared OSM account boundary',()=>{
  it('rejects personal-account fallback and credential-bearing public status responses',()=>{
    const status={accountMode:'SHARED',configured:true,connected:true,origin:'https://master.apis.dev.openstreetmap.org',osmUserId:'73',displayName:'Synthetic mapper'};
    expect(parseSharedOsmStatus(status)).toEqual(status);
    expect(()=>parseSharedOsmStatus({...status,accessToken:'synthetic-token-must-not-reach-browser'})).toThrow('unavailable');
    const lease={accessToken:'synthetic-fixture-token-only',origin:status.origin,osmUserId:'73',actorUserId:users[0],approvalSha256:'a'.repeat(64),expiresAt:new Date(Date.now()+60000).toISOString()};
    expect(()=>parseSharedOsmLease(lease)).toThrow('not been commissioned');
    expect(parseSharedOsmLease({...lease,accountMode:'SHARED'}).accountMode).toBe('SHARED');
  });
  it('preserves the existing public contribution shapes while retaining private account bindings',()=>{
    const stored={id:users[0],state:'UNCERTAIN',publishedBy:users[0],publishingAccount:{mode:'SHARED',osmUserId:'73'}};
    expect(osmPublicPayload([stored])).toEqual([{id:users[0],state:'UNCERTAIN',publishedBy:users[0]}]);
    expect(stored.publishingAccount).toEqual({mode:'SHARED',osmUserId:'73'});
  });
  it.each(users)('returns the same shared identity with request-scoped authority for %s',async userId=>{
    let allowed=true;
    const authorize=vi.fn(async(input:RockdevAuthorizationInput)=>{
      if(!allowed)throw new PlatformRockdevAuthorizationError('denied','Revoked','DEFAULT_DENY');
      return {topomareUserId:userId,displayName:'Synthetic curator',credentialKind:'BROWSER_SESSION' as const,
        providerDecisionId:'99999999-9999-4999-8999-999999999999',providerDecisionSha256:'a'.repeat(64)};
    });
    const call=vi.fn(async()=>({accountMode:'SHARED',configured:true,connected:true,origin:'https://master.apis.dev.openstreetmap.org',osmUserId:'73',displayName:'Synthetic shared mapper'}));
    const server=createServer({pool:{} as never,access:new AccessService({authorize}),catalogProposals:{} as never,platformOsm:{call},
      osm:{origin:'https://master.apis.dev.openstreetmap.org',publishingEnabled:true}});
    try{
      const response=await server.inject({method:'GET',url:'/v1/rockdev/osm/account',headers:{cookie:'platform_session=synthetic',host:'rockdev.test.invalid',origin:'https://rockdev.test.invalid','x-topomare-csrf':'synthetic'}});
      expect(response.statusCode).toBe(200);expect(response.json()).toMatchObject({accountMode:'SHARED',osmUserId:'73'});
      expect(call).toHaveBeenCalledOnce();expect(call.mock.calls[0]).toMatchObject(['status',{permissionKey:'rockdev.osm.publish',method:'GET',path:'/v1/rockdev/osm/account',credential:{kind:'BROWSER_SESSION'}},{}]);
      for(const [method,url] of [['POST','/v1/rockdev/osm/connect'],['POST','/v1/rockdev/osm/callback'],['DELETE','/v1/rockdev/osm/account']] as const){
        const rejected=await server.inject({method,url,headers:{cookie:'platform_session=synthetic',host:'rockdev.test.invalid',origin:'https://rockdev.test.invalid','x-topomare-csrf':'synthetic'},payload:{}});
        expect(rejected.statusCode).toBe(409);expect(rejected.json().error).toBe('osm_shared_account_managed');
      }
      expect(call).toHaveBeenCalledOnce();allowed=false;
      const denied=await server.inject({method:'GET',url:'/v1/rockdev/osm/account',headers:{cookie:'platform_session=synthetic',host:'rockdev.test.invalid',origin:'https://rockdev.test.invalid','x-topomare-csrf':'synthetic'}});
      expect(denied.statusCode).toBe(403);expect(call).toHaveBeenCalledOnce();
    }finally{await server.close();}
  });
  it('does not reveal or lease shared credentials to an ordinary administrator',async()=>{
    const call=vi.fn();
    const server=createServer({pool:{} as never,access:new AccessService({authorize:async()=>{
      throw new PlatformRockdevAuthorizationError('denied','OSM curator required','DEFAULT_DENY');
    }}),catalogProposals:{} as never,platformOsm:{call}});
    try{
      for(const [method,url] of [['GET','/v1/rockdev/osm/account'],['POST',`/v1/rockdev/osm/candidates/${users[0]}/publish`],['POST',`/v2/rockdev/osm/contributions/${users[0]}/reconcile`]] as const){
        const response=await server.inject({method,url,headers:{cookie:'platform_session=synthetic',host:'rockdev.test.invalid',origin:'https://rockdev.test.invalid','x-topomare-csrf':'synthetic'},...(method==='POST'?{payload:{}}:{})});
        expect(response.statusCode).toBe(403);
      }
      expect(call).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it('permits shared recovery only with the retained public account and preserves legacy boundaries',()=>{
    const lease={accountMode:'SHARED' as const,accessToken:'synthetic-fixture-token-only',origin:'https://master.apis.dev.openstreetmap.org',
      osmUserId:'73',actorUserId:users[1]!,approvalSha256:'a'.repeat(64),expiresAt:new Date(Date.now()+60000).toISOString()};
    const upload={publishedBy:users[0],publishingAccount:{mode:'SHARED' as const,osmUserId:'73'}};
    expect(canReconcileUpload(upload,users[1]!,lease)).toBe(true);
    expect(canReconcileUpload(upload,users[1]!,{...lease,osmUserId:'74'})).toBe(false);
    expect(canReconcileUpload({publishedBy:users[0]},users[0]!,lease)).toBe(false);
    const {accountMode:_,...personal}=lease;
    expect(canReconcileUpload({publishedBy:users[0]},users[0]!,personal)).toBe(true);
    expect(canReconcileUpload({publishedBy:users[0]},users[1]!,personal)).toBe(false);
  });
});

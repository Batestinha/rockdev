import {reviewOpportunity} from '../src/rockdev/opportunity-review.js';
vi.mock('../src/rockdev/opportunity-review.js',()=>({reviewOpportunity:vi.fn(async()=>({reviewed:true}))}));
import Fastify from 'fastify';
import {describe,expect,it,vi} from 'vitest';
import {registerDiscoveryRoutes} from '../src/rockdev/discovery-routes.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {DiscoveryMapIndex} from '../src/rockdev/discovery-map-index.js';
import type {DatabasePool} from '../src/database.js';

describe('discovery map invalidation boundaries',()=>{
  it('keeps read-only POSTs from forcing identity reloads and invalidates a reviewed candidate',async()=>{
    const pool={query:vi.fn(async()=>({rows:[]}))} as unknown as DatabasePool,server=Fastify();
    const index=new DiscoveryMapIndex(pool,async()=>new Map()),invalidate=vi.spyOn(index,'invalidate'),identities=vi.spyOn(index,'invalidateIdentities');
    const service=new DiscoveryService(pool),candidate=vi.spyOn(service,'candidate').mockResolvedValue({candidateId:'00000000-0000-4000-8000-000000000002'} as never);
    const review=vi.mocked(reviewOpportunity);
    registerDiscoveryRoutes({server,pool,service,mapIndex:index,places:{correctFromObservation:vi.fn(),reviewDiscoveryCandidate:review} as never,
      sharedClimbing:{} as never,climbingCredential:()=> 'original-user-credential',
      authorize:async(_r,_reply,_permission,work)=>work({topomareUserId:'00000000-0000-4000-8000-000000000001'} as never),
      domainError:(_error,reply)=>reply.code(400).send({error:'invalid'}),serviceAuthorized:()=>false,mediaGateway:undefined});
    try{
      for(let i=0;i<5;i++)expect((await server.inject({method:'POST',url:'/v1/rockdev/discovery/opportunity-sources',payload:{placeIds:[]}})).statusCode).toBe(200);
      expect(invalidate).not.toHaveBeenCalled();expect(identities).not.toHaveBeenCalled();expect(pool.query).not.toHaveBeenCalled();
      const id='00000000-0000-4000-8000-000000000002';
      expect((await server.inject({method:'POST',url:'/v7/rockdev/detector/candidates/'+id+'/review',payload:{}})).statusCode).toBe(200);
      expect(candidate).toHaveBeenCalled();expect(review).toHaveBeenCalled();expect(identities).toHaveBeenCalledExactlyOnceWith();expect(invalidate).toHaveBeenCalledExactlyOnceWith([id]);
    }finally{await server.close();}
  });
});

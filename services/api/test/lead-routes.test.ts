import Fastify from 'fastify';
import {describe,expect,it,vi} from 'vitest';
import {registerLeadRoutes} from '../src/rockdev/lead-routes.js';
import {LeadError} from '../src/rockdev/lead-reconciliation.js';
import type {LeadService} from '../src/rockdev/lead-service.js';
import type {LeadProjection} from '../src/rockdev/lead-projection.js';

const person='7b0e1f0a-3c1d-4a56-9d6c-0d2a5c1f9e10',id='018fd3dd-7f55-7c33-b2c7-66c6f7f14d02';
function harness(permissions:string[]){
  const calls:[string,...unknown[]][]=[];
  const record=(name:string,answer:unknown={ok:name})=>vi.fn(async(...args:unknown[])=>{calls.push([name,...args]);return answer;});
  const leads={geography:record('geography'),query:record('query'),matches:record('matches'),dossier:record('dossier'),report:record('report'),recordFinding:record('finding'),
    withdrawFinding:record('withdraw'),merge:record('merge'),split:record('split'),decideMatch:record('decide'),
    recordSearched:record('searched'),withdrawSearched:record('unsearch'),resolveLead:record('resolve')};
  const projection={status:record('status'),startMigration:record('start'),report:record('fresh')};
  const server=Fastify();
  registerLeadRoutes(server,async(_request,reply,permission,operation)=>
    permissions.includes(permission)?operation({topomareUserId:person} as never):reply.code(403).send({error:'permission_denied'}),
    leads as unknown as LeadService,projection as unknown as LeadProjection);
  return {server,calls,leads};
}
describe('lead routes',()=>{
  it('only serves private geographic totals and branches to RockDev viewers',async()=>{
    for(const permissions of [[],['rockdev.view']]){
      const {server,calls}=harness(permissions);
      for(const suffix of ['','&branch=region:nuts:PT19']){
        const response=await server.inject({method:'GET',url:'/v1/rockdev/leads/geography?family=boulder'+suffix});
        expect(response.statusCode).toBe(permissions.length?200:403);
        if(permissions.length)expect(response.headers['cache-control']).toBe('private, no-store');
      }
      expect(calls.map(c=>c[0])).toEqual(permissions.length?['geography','geography']:[]);
      await server.close();
    }
  });
  it('lets everyone in RockDev read leads and nothing else',async()=>{
    const {server,calls}=harness(['rockdev.view']);
    for(const url of ['/v1/rockdev/leads?west=-9&south=38&east=-8&north=39',`/v1/rockdev/leads/${id}`,'/v1/rockdev/leads/matches','/v1/rockdev/leads/migration']){
      const response=await server.inject({method:'GET',url});
      expect(response.statusCode).toBe(200);expect(response.headers['cache-control']).toBe('private, no-store');
    }
    expect(calls.map(call=>call[0])).toEqual(['query','dossier','matches','status']);
    expect(calls[2]).toEqual(['matches','PENDING',100]);
    for(const url of ['/v1/rockdev/leads',`/v1/rockdev/leads/${id}/findings`,`/v1/rockdev/leads/findings/${id}/withdrawal`,`/v1/rockdev/leads/${id}/merge`,
      `/v1/rockdev/leads/${id}/split`,`/v1/rockdev/leads/matches/${id}/decision`,'/v1/rockdev/leads/migration'])
      expect((await server.inject({method:'POST',url,payload:{}})).statusCode).toBe(403);
    expect(calls).toHaveLength(4);
  });
  it('separates contributing, curating and administering, and takes the acting person from the session',async()=>{
    const contributor=harness(['rockdev.view','rockdev.location.create']);
    expect((await contributor.server.inject({method:'POST',url:'/v1/rockdev/leads',payload:{actor:'someone-else'}})).statusCode).toBe(200);
    expect((await contributor.server.inject({method:'POST',url:`/v1/rockdev/leads/${id}/findings`,payload:{a:1}})).statusCode).toBe(200);
    expect((await contributor.server.inject({method:'POST',url:`/v1/rockdev/leads/findings/${id}/withdrawal`,payload:{}})).statusCode).toBe(200);
    expect(contributor.calls).toEqual([['report',person,{actor:'someone-else'}],['finding',person,id,{a:1}],['withdraw',person,id,{}]]);
    expect((await contributor.server.inject({method:'POST',url:`/v1/rockdev/leads/${id}/merge`,payload:{}})).statusCode).toBe(403);
    expect((await contributor.server.inject({method:'POST',url:'/v1/rockdev/leads/migration',payload:{operation:'report'}})).statusCode).toBe(403);
    const curator=harness(['rockdev.view','rockdev.curate']);
    for(const part of [`${id}/merge`,`${id}/split`,`matches/${id}/decision`])expect((await curator.server.inject({method:'POST',url:'/v1/rockdev/leads/'+part,payload:{}})).statusCode).toBe(200);
    expect(curator.calls.map(call=>call.slice(0,3))).toEqual([['merge',person,id],['split',person,id],['decide',person,id]]);
    expect((await curator.server.inject({method:'POST',url:'/v1/rockdev/leads',payload:{}})).statusCode).toBe(403);
    const admin=harness(['rockdev.admin']);
    expect((await admin.server.inject({method:'POST',url:'/v1/rockdev/leads/migration',payload:{operation:'start'}})).statusCode).toBe(400);
    expect((await admin.server.inject({method:'POST',url:'/v1/rockdev/leads/migration',payload:{operation:'start',runId:id}})).statusCode).toBe(200);
    expect((await admin.server.inject({method:'POST',url:'/v1/rockdev/leads/migration',payload:{operation:'report'}})).statusCode).toBe(200);
    expect(admin.calls).toEqual([['start','user:'+person,id],['fresh']]);
  });
  it('lets contributors record searched ground and keeps completing, busting and reopening for those who change stages',async()=>{
    const contributor=harness(['rockdev.view','rockdev.location.create']);
    expect((await contributor.server.inject({method:'POST',url:`/v1/rockdev/leads/${id}/searched`,payload:{whole:true}})).statusCode).toBe(200);
    expect((await contributor.server.inject({method:'POST',url:`/v1/rockdev/leads/searched/${id}/withdrawal`,payload:{}})).statusCode).toBe(200);
    expect((await contributor.server.inject({method:'POST',url:`/v1/rockdev/leads/${id}/resolution`,payload:{resolution:'BUSTED'}})).statusCode).toBe(403);
    expect(contributor.calls).toEqual([['searched',person,id,{whole:true}],['unsearch',person,id,{}]]);
    const reader=harness(['rockdev.view']);
    for(const part of [`${id}/searched`,`searched/${id}/withdrawal`,`${id}/resolution`])expect((await reader.server.inject({method:'POST',url:'/v1/rockdev/leads/'+part,payload:{}})).statusCode).toBe(403);
    const steward=harness(['rockdev.view','rockdev.location.transition']);
    expect((await steward.server.inject({method:'POST',url:`/v1/rockdev/leads/${id}/resolution`,payload:{resolution:'COMPLETED'}})).statusCode).toBe(200);
    expect((await steward.server.inject({method:'POST',url:`/v1/rockdev/leads/${id}/searched`,payload:{}})).statusCode).toBe(403);
    expect(steward.calls).toEqual([['resolve',person,id,{resolution:'COMPLETED'}]]);
  });
  it('answers refusals a person can act on and a missing lead as not found',async()=>{
    const {server,leads}=harness(['rockdev.view','rockdev.location.create']);
    leads.dossier.mockResolvedValueOnce(undefined);
    expect((await server.inject({method:'GET',url:`/v1/rockdev/leads/${id}`})).json()).toMatchObject({error:'lead_not_found'});
    expect((await server.inject({method:'GET',url:'/v1/rockdev/leads/not-a-uuid'})).statusCode).toBe(400);
    leads.recordFinding.mockRejectedValueOnce(new LeadError(409,'lead_changed','This lead changed since it was read.',{leadId:id,revision:7}));
    const response=await server.inject({method:'POST',url:`/v1/rockdev/leads/${id}/findings`,payload:{}});
    expect(response.statusCode).toBe(409);expect(response.json()).toEqual({error:'lead_changed',message:'This lead changed since it was read.',leadId:id,revision:7});
  });
});

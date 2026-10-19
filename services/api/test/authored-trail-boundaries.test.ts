import {randomUUID} from 'node:crypto';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {createTrailRecord} from '@topomare/rockdev-contracts';
import {createServer} from '../src/server.js';
import {RockdevTrailService} from '../src/rockdev/trail-service.js';

afterEach(()=>vi.restoreAllMocks());
const actor=randomUUID(),trailId=randomUUID();
const fields={name:'Retained drawing',notes:'',difficulty:null,
  geometry:{type:'LineString' as const,coordinates:[[-9,38] as [number,number],[-8.99,38.01] as [number,number]]}};
const headers={cookie:'session=fixture',origin:'https://rockdev.topomare.de','x-topomare-csrf':'fixture-csrf'};
function fixture(kind='BROWSER_SESSION'){
  const query=vi.fn(async()=>{throw Error('Unexpected database call');});
  const authorize=vi.fn(async(_input,operation)=>operation({topomareUserId:actor,credentialKind:kind}));
  const server=createServer({logger:false,pool:{query} as never,access:{runAuthorized:authorize} as never,
    catalogProposals:{} as never,catalogEvidenceToken:'catalog-evidence-service-token-000001',
    featureFlags:{spatialEpoch:true,dgtAcquisition:false,discovery:false}});
  return {server,query,authorize};
}
describe('independent trail request boundaries',()=>{
  it('uses curate permission, binds the authenticated actor, and accepts free geometry without approach evidence',async()=>{
    const {server,authorize,query}=fixture(),record=createTrailRecord(actor,trailId,fields,new Date().toISOString());
    const body={...fields,trailId,mutationId:randomUUID(),observedAt:new Date().toISOString()};
    const create=vi.spyOn(RockdevTrailService.prototype,'create').mockResolvedValue({mutationId:body.mutationId,record});
    try{const response=await server.inject({method:'POST',url:'/v3/rockdev/trails',headers,payload:body});
      expect(response.statusCode).toBe(201);expect(authorize.mock.calls[0]![0]).toMatchObject({permissionKey:'rockdev.curate'});
      expect(create).toHaveBeenCalledWith(actor,body);expect(query).not.toHaveBeenCalled();
      const csrf=await server.inject({method:'POST',url:'/v3/rockdev/trails',headers:{cookie:headers.cookie},payload:body});
      expect(csrf.statusCode).toBe(403);expect(create).toHaveBeenCalledTimes(1);
    }finally{await server.close();}
  });
  it.each([1,2])('requires an upgrade for retired v%s trail writes before invoking storage',async version=>{
    const {server,query,authorize}=fixture();
    try{
      const response=await server.inject({method:'POST',url:`/v${version}/rockdev/trails`,headers,
        payload:{...fields,trailId,mutationId:randomUUID(),observedAt:new Date().toISOString()}});
      expect(response.statusCode).toBe(426);
      expect(query).not.toHaveBeenCalled();expect(authorize).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it.each([
    {method:'POST' as const,url:'/v15/rockdev/offline/workspace',payload:{trailIds:[]}},
    {method:'POST' as const,url:'/v12/rockdev/offline/batches',payload:{}},
    {method:'GET' as const,url:'/v12/rockdev/offline/batches/'+randomUUID()},
  ])('rejects bearer credentials before offline storage for $url',async endpoint=>{
    const {server,query}=fixture('BEARER');
    try{const response=await server.inject({...endpoint,headers:{authorization:'Bearer fixture-token'}});
      expect(response.statusCode).toBe(403);expect(response.json()).toEqual({error:'browser_session_required'});
      expect(query).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it('returns the saved record for a modified create after a lost acknowledgement',async()=>{
    const record=createTrailRecord(actor,trailId,fields,new Date().toISOString());
    const query=vi.fn(async(sql:string)=>({rows:sql==='SELECT payload FROM rockdev.authored_trails WHERE id=$1'?[{payload:record}]:[],rowCount:0}));
    const release=vi.fn(),service=new RockdevTrailService({connect:async()=>({query,release})} as never);
    await expect(service.create(actor,{...fields,trailId,name:'Changed while retrying',mutationId:randomUUID(),observedAt:new Date().toISOString()}))
      .rejects.toMatchObject({code:'idempotency_conflict',current:record});
    expect(query).toHaveBeenCalledWith('ROLLBACK');expect(release).toHaveBeenCalledOnce();
    expect(query.mock.calls.some(([sql])=>sql.startsWith('INSERT'))).toBe(false);
  });
});

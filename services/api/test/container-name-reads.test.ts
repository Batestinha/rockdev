import {afterEach,describe,expect,it,vi} from 'vitest';
import {createServer} from '../src/server.js';
import {RockdevPlaceService} from '../src/rockdev/place-service.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {DiscoveryLearningService} from '../src/rockdev/discovery-learning-service.js';
import {PlatformRockdevAuthorizationError} from '../src/platform-rockdev-authorization-provider.js';
import {RockdevPlaceDisplayNameSchema,RockdevPlaceRenameRequestSchema} from '@topomare/rockdev-contracts';
const id='60000000-0000-4000-8000-000000000001';
const headers={authorization:'Bearer synthetic-test'};
function fixture(){
  const query=vi.fn().mockResolvedValue({rows:[{id,name_components:['Amores','Califórnia','Pedra do Sol']}]});
  const runAuthorized=vi.fn(async(_request:unknown,operation:(actor:unknown)=>Promise<unknown>)=>operation({topomareUserId:id,credentialKind:'BEARER'}));
  const server=createServer({logger:false,pool:{query} as never,access:{runAuthorized} as never,catalogProposals:{} as never,
    featureFlags:{spatialEpoch:true,dgtAcquisition:false,discovery:true,offlineSyncV9:false}});
  return {server,query,runAuthorized};
}
afterEach(()=>vi.restoreAllMocks());
describe('localized composed-name read boundary',()=>{
  it('keeps legacy reads bounded and localizes opted-in authorized reads in both languages',async()=>{
    vi.spyOn(RockdevPlaceService.prototype,'detailV6').mockImplementation(async()=>({place:{placeId:id,name:'Amores'}} as never));
    const {server,query}=fixture();
    try{
      for(const [language,name] of [[undefined,'Amores'],['en','Amores, Califórnia and Pedra do Sol'],['pt','Amores, Califórnia e Pedra do Sol']] as const){
        const response=await server.inject({method:'GET',url:`/v5/rockdev/places/${id}?detailContract=6`,
          headers:{...headers,...(language?{'x-rockdev-name-language':language}:{})}});
        expect(response.statusCode).toBe(200);expect(response.json().place.name).toBe(name);
        if(language)expect(response.headers.vary).toContain('x-rockdev-name-language');
      }
      expect(query).toHaveBeenCalledTimes(2);expect(query.mock.calls[0]![1]).toEqual([[id]]);
    }finally{await server.close();}
  });
  it('never looks up names after authorization denial',async()=>{
    const {server,query,runAuthorized}=fixture();
    runAuthorized.mockRejectedValue(new PlatformRockdevAuthorizationError('denied','fixture denied','GRANT_REVOKED'));
    try{
      const response=await server.inject({method:'GET',url:`/v5/rockdev/places/${id}?detailContract=6`,headers:{...headers,'x-rockdev-name-language':'pt'}});
      expect(response.statusCode).toBe(403);expect(query).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it('does not truncate long composed labels or relax the individual rename limit',()=>{
    const name=['A'.repeat(240),'B'.repeat(240)].join(' and ');
    expect(RockdevPlaceDisplayNameSchema.parse(name)).toBe(name);
    expect(RockdevPlaceRenameRequestSchema.safeParse({mutationId:id,expectedAggregateRevision:1,name}).success).toBe(false);
  });
});
describe('learning evidence on the established authorized status route',()=>{
  it('selects evidence only explicitly, retains the ordinary response and rejects unknown selectors',async()=>{
    const status=vi.spyOn(DiscoveryService.prototype,'status').mockResolvedValue({fixture:'status'} as never);
    const evidence=vi.spyOn(DiscoveryLearningService.prototype,'evidence').mockResolvedValue({fixture:'evidence'} as never);
    const {server,runAuthorized,query}=fixture();
    try{
      for(const [suffix,expected] of [['','status'],['?detail=learning-evidence','evidence']]){
        const response=await server.inject({method:'GET',url:'/v5/rockdev/detector/status'+suffix,headers});
        expect(response.statusCode).toBe(200);expect(response.json()).toEqual({fixture:expected});
        expect(response.headers['cache-control']).toBe('private, no-store');
        expect(runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({permissionKey:'rockdev.view'});
      }
      expect((await server.inject({method:'GET',url:'/v5/rockdev/detector/status?detail=unknown',headers})).statusCode).toBe(400);
      expect(status).toHaveBeenCalledTimes(1);expect(evidence).toHaveBeenCalledTimes(1);expect(query).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
});

import {describe,expect,it,vi} from 'vitest';
import {AccessService} from '../src/access-service.js';
import {PlatformRockdevAuthorizationError} from '../src/platform-rockdev-authorization-provider.js';
import {createServer} from '../src/server.js';

const actor={topomareUserId:'018fd3dd-7f55-7c33-b2c7-66c6f7f14d01',displayName:'Fixture',
  credentialKind:'BEARER' as const,providerDecisionId:'018fd3dd-7f55-7c33-b2c7-66c6f7f14d02',providerDecisionSha256:'a'.repeat(64)};
const path='/v6/rockdev/places/children?includeArchived=false&limit=200&west=-9.1&east=-9&south=38.4&north=38.5';
describe('map-child route authorization and management capabilities',()=>{
  it.each(['viewer','curator','unregistered','denied'] as const)('handles %s without silently granting management',async role=>{
    const permissions:string[]=[];
    const access=new AccessService({authorize:async input=>{
      expect(input.method).toBe('GET');expect(input.path).toBe(path);
      permissions.push(input.permissionKey);
      expect(['rockdev.view','rockdev.curate']).toContain(input.permissionKey);
      if(role==='denied'||role==='viewer'&&input.permissionKey==='rockdev.curate')
        throw new PlatformRockdevAuthorizationError('denied','Fixture denied','DEFAULT_DENY');
      if(role==='unregistered'&&input.permissionKey==='rockdev.curate')
        throw new PlatformRockdevAuthorizationError('provider_invalid','Fixture catalogue omitted the capability');
      return actor;
    }});
    const query=vi.fn(async()=>({rows:[]})),release=vi.fn(),connect=vi.fn(async()=>({query,release}));
    const server=createServer({pool:{connect} as never,access,catalogProposals:{submit:vi.fn()} as never,
      catalogEvidenceToken:'catalog-evidence-service-token-000001',featureFlags:{spatialEpoch:true,dgtAcquisition:false,discovery:false}});
    try{
      const response=await server.inject({method:'GET',url:path,headers:{authorization:'Bearer fixture-map-reader'}});
      expect(permissions).toEqual(role==='denied'?['rockdev.view']:['rockdev.view','rockdev.curate']);
      if(role==='denied'){expect(response.statusCode).toBe(403);expect(connect).not.toHaveBeenCalled();}
      else if(role==='unregistered'){
        // Regression control: exactly the production failure, not a network
        // timeout, must remain visible rather than being converted to a grant.
        expect(response.statusCode).toBe(502);expect(response.json()).toMatchObject({error:'provider_invalid'});
        expect(query).toHaveBeenCalledWith('ROLLBACK');
      }else{
        expect(response.statusCode).toBe(200);expect(response.json()).toMatchObject({contract:'topomare.rockdev.map-children.v1',places:[],nextCursor:null});
        expect(query).toHaveBeenCalledWith('COMMIT');
      }
      if(role!=='denied')expect(release).toHaveBeenCalledTimes(1);
    }finally{await server.close();}
  });
});

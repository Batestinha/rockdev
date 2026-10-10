import {describe,it,expect,vi} from 'vitest';
import {resolveCesiumIonEndpoint} from '../src/rockdev/cesium-ion-broker.js';
const accessToken='never-return-this-ion-token';
const endpoint={type:'3DTILES',externalType:'3DTILES',options:{url:'https://tile.googleapis.com/v1/3dtiles/root.json?key=synthetic'},
  attributions:[{html:'Google fixture credit',collapsible:false}]};
describe('Cesium ion asset broker',()=>{
  it('uses a fixed asset and bearer header, returning only the streaming endpoint and credits',async()=>{
    const fetcher=vi.fn(async()=>Response.json(endpoint));
    const result=await resolveCesiumIonEndpoint(accessToken,fetcher as typeof fetch);
    expect(fetcher).toHaveBeenCalledWith('https://api.cesium.com/v1/assets/2275207/endpoint',expect.objectContaining({
      redirect:'error',headers:{authorization:'Bearer '+accessToken,accept:'application/json'}}));
    expect(result).toEqual({url:endpoint.options.url,attributions:[{html:'Google fixture credit',showOnScreen:true}]});
    expect(JSON.stringify(result)).not.toContain(accessToken);
  });
  it.each([[401,'INVALID'],[403,'INVALID'],[429,'QUOTA_EXCEEDED'],[502,'NETWORK_ERROR'],[404,'PROVIDER_DRIFT']])(
    'classifies HTTP %s without exposing upstream details',async(status,result)=>{
      const fetcher=vi.fn(async()=>new Response(accessToken,{status:Number(status)}));
      await expect(resolveCesiumIonEndpoint(accessToken,fetcher as typeof fetch)).rejects.toMatchObject({result,message:'Cesium ion endpoint unavailable'});
  });
  it.each(['http://tile.googleapis.com/v1/3dtiles/root.json','https://attacker.test/v1/3dtiles/root.json',
    'https://tile.googleapis.com/other','https://user:password@tile.googleapis.com/v1/3dtiles/root.json'])(
    'rejects an unexpected endpoint %s',async url=>{
      await expect(resolveCesiumIonEndpoint(accessToken,async()=>Response.json({...endpoint,options:{url}})))
        .rejects.toMatchObject({result:'PROVIDER_DRIFT'});
  });
  it('bounds response bytes and normalizes network errors',async()=>{
    await expect(resolveCesiumIonEndpoint(accessToken,async()=>new Response('x'.repeat(65537)))).rejects.toMatchObject({result:'PROVIDER_DRIFT'});
    await expect(resolveCesiumIonEndpoint(accessToken,async()=>{throw Error(accessToken);})).rejects.toMatchObject({result:'NETWORK_ERROR',message:'Cesium ion endpoint unavailable'});
  });
});

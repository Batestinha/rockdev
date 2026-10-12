import {readFile} from 'node:fs/promises';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {createNavigationProvider} from '../../../apps/rockdev-web/src/navigation-provider.js';
import {createServer} from '../src/server.js';

afterEach(()=>{vi.unstubAllGlobals();vi.restoreAllMocks();});

describe('browser navigation request HTTP boundary',()=>{
  it.each(['car','walking','cycling'] as const)('routes the reported coordinates in %s mode through the real browser helper and API parser',async(mode)=>{
    const route=await readFile(new URL('../../../apps/rockdev-web/test/fixtures/navigation/valhalla-osrm.json',import.meta.url),'utf8');
    const engine=vi.fn(async()=>new Response(route,{headers:{'content-type':'application/json'}}));
    // The API captures its upstream transport at construction. Only the router
    // and authorization provider are synthetic; its HTTP route and parser run.
    vi.stubGlobal('fetch',engine);
    const actor={topomareUserId:'05dfbe71-f768-49fa-b77a-acfa39d8e420'};
    const access={runAuthorized:vi.fn(async(_input,operation)=>operation(actor))};
    const server=createServer({pool:{} as never,access:access as never,catalogProposals:{} as never,
      catalogEvidenceToken:'test-catalog-token',logger:false,navigationOrigin:'http://navigation.fixture:8002'});
    vi.stubGlobal('document',{cookie:'__Host-topomare-csrf=fixture-csrf'});
    vi.stubGlobal('fetch',async(path:string,init:RequestInit)=>{
      // Request supplies the browser's implicit text/plain type when a string
      // body omits Content-Type. Passing an object to inject would hide the bug.
      const request=new Request(new URL(path,'https://rockdev.fixture'),init);
      expect(new URL(request.url).pathname).toBe('/api/v4/rockdev/navigation/route');
      expect(init.credentials).toBe('same-origin');
      const response=await server.inject({method:'POST',url:'/v4/rockdev/navigation/route',
        headers:{...Object.fromEntries(request.headers),host:'rockdev.fixture',
          origin:'https://rockdev.fixture',cookie:'platform_session=fixture-session'},
        payload:await request.text()});
      return new Response(response.body,{status:response.statusCode,headers:{'content-type':'application/json'}});
    });
    const command={origin:[-8.87051,38.53587] as [number,number],destination:[-9.08966,38.44151] as [number,number],
      mode,language:'pt-PT' as const};
    try{
      const malformed=await apiRequest('/v4/rockdev/navigation/route',{method:'POST',body:JSON.stringify(command)});
      expect(malformed.status).toBe(400);
      expect(await malformed.json()).toMatchObject({error:'invalid_request',issues:[{expected:'object',received:'string'}]});
      expect(engine).not.toHaveBeenCalled();

      const result=await createNavigationProvider(()=>true).route(command,new AbortController().signal);
      expect(JSON.parse(new TextDecoder().decode(result))).toEqual(JSON.parse(route));
      expect(engine).toHaveBeenCalledOnce();
      const [url,options]=engine.mock.calls[0] as unknown as [URL,RequestInit];
      expect(url.href).toBe('http://navigation.fixture:8002/route');
      expect(JSON.parse(String(options.body))).toMatchObject({locations:[{lon:-8.87051,lat:38.53587},{lon:-9.08966,lat:38.44151}],
        costing:{car:'auto',walking:'pedestrian',cycling:'bicycle'}[mode],language:'pt-PT'});
      expect(access.runAuthorized.mock.calls.at(-1)?.[0]).toMatchObject({permissionKey:'rockdev.view',
        credential:{kind:'BROWSER_SESSION',csrf:'fixture-csrf',origin:'https://rockdev.fixture'}});
    }finally{await server.close();}
  });
});

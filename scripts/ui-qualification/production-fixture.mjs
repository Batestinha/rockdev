// Isolated production assets and current synthetic HTTP contracts; never forwards to a deployed service.
import {createServer} from 'node:http';
import {readFile,stat} from 'node:fs/promises';
import {resolve,extname,sep} from 'node:path';
import {workspaceHttpFixture} from '../tests/workspace-http-fixture.mjs';
import {catalog} from '../tests/workspace-discovery-fixtures.mjs';
import {isolatedBrowserHeaders} from '../tests/workspace-drawpile-boundary.mjs';
import {phoneRequestFixture} from '../tests/workspace-phone-fixtures.mjs';
import {RockdevMapCatalogV6Schema,OverlayCatalogV2Schema,RockdevSearchQueryV6Schema,RockdevSearchResponseV6Schema} from '@topomare/rockdev-contracts';
import {httpCompletionBarrier} from './connected-header.mjs';
const session={authenticated:true,user:{id:'10000000-0000-4000-8000-000000000099',displayName:'Synthetic qualification contributor'}};
const mime={'.html':'text/html','.js':'application/javascript','.css':'text/css','.json':'application/json','.png':'image/png',
  '.svg':'image/svg+xml','.wasm':'application/wasm','.woff2':'font/woff2','.pbf':'application/x-protobuf'};
export async function productionFixture({build,role='admin',report={fixtureErrors:[]}}){
  let fixture,base;
      const http=httpCompletionBarrier();
      const server=createServer(async(request,response)=>{
        try{
          const url=new URL(request.url,base),path=url.pathname;
          http.observe(path,response);
          const json=(value,status=200)=>{response.writeHead(status,{'content-type':'application/json',...isolatedBrowserHeaders});response.end(JSON.stringify(value));};
          if(path==='/api/v6/rockdev/map-catalog')return json(RockdevMapCatalogV6Schema.parse({...catalog,schemaVersion:6,contract:'topomare.rockdev.map-catalog.v6',
            navigationEnabled:false,navigationDatasets:[],sources:catalog.sources.filter(s=>s.kind==='XYZ_RASTER')})); // OSM archives assessed separately.
          if(path==='/api/v1/rockdev/notifications')return json({items:[{sequence:1,
            id:'a0000000-0000-4000-8000-000000000001',executionId:null,
            stageId:'a0000000-0000-4000-8000-000000000002',manualRequestId:null,
            name:'Retained completion',completedAt:'2026-10-17T12:00:00.000Z',
            counts:{total:1,resolved:1,scanned:1,skipped:0,unavailable:0,blocked:0,partial:0,excludedSquareMetres:0},
            paused:true,pauseGeneration:1,read:false,href:'/?view=map&panel=discovery&discoveryView=activity'}],
            unread:1,highWater:1,nextBefore:null});
          if(path==='/api/v2/rockdev/overlays')return json(OverlayCatalogV2Schema.parse({schemaVersion:2,layers:[]}));
          if(path==='/api/v6/rockdev/search'){
            const query=RockdevSearchQueryV6Schema.parse(Object.fromEntries(url.searchParams));
            return json(RockdevSearchResponseV6Schema.parse({schemaVersion:6,contract:'topomare.rockdev.search.v6',query,
              rockdev:{state:'READY',entries:[],nextCursor:null,message:null},
              geographic:{state:'READY',entries:[],nextCursor:null,message:null,snapshot:null,coverage:'PORTUGAL'}}));
          }
          if(path==='/api/v3/rockdev/trails')return json({records:[],nextCursor:null});
          if(path.startsWith('/api/')||path.startsWith('/platform-api/')){
            let postData='';for await(const chunk of request)postData+=chunk;
            const sourceRequest={url:url.href,method:request.method,postData};
            if(await phoneRequestFixture(response,sourceRequest,async(_res,value,status=200)=>json(value,status)))return;
            return await fixture.handle({requestId:response,request:{url:url.href,method:request.method,postData}});
          }
          if(path.startsWith('/tiles/')){response.writeHead(200,{'content-type':'image/png',...isolatedBrowserHeaders});return response.end(await readFile(resolve('scripts/tests/workspace-grid-background.png')));}
          const file=resolve(build,'.'+(path==='/'?'/index.html':path));
          if(!file.startsWith(build+sep)||!(await stat(file).catch(()=>null))?.isFile()){response.writeHead(404);return response.end();}
          response.writeHead(200,{'content-type':mime[extname(file)]??'application/octet-stream',...isolatedBrowserHeaders});
          response.end(await readFile(file));
        }catch(error){report.fixtureErrors.push(String(error));if(!response.headersSent)response.writeHead(500);response.end();}
      });
      await new Promise(r=>server.listen(0,'127.0.0.1',r));base=`http://127.0.0.1:${server.address().port}`;
      fixture=await workspaceHttpFixture({base,session,fixtureRole:role,pointCommunity:true});
  return {base,fixture,http,server,close:async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}};
}

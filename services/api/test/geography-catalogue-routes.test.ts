import Fastify from 'fastify';
import {describe,expect,it} from 'vitest';
import {GeographyClient} from '@topomare/geography-client';
import {CatalogueOperationSchema,registerGeographyCatalogueRoutes} from '../src/rockdev/geography-catalogue-routes.js';

const person='7b0e1f0a-3c1d-4a56-9d6c-0d2a5c1f9e10',id='018fd3dd-7f55-7c33-b2c7-66c6f7f14d02';
function harness(answer:(url:URL,init:RequestInit)=>Response,permissions=['rockdev.view','rockdev.admin'],configured=true){
  const seen:{url:URL;method:string;body:unknown}[]=[];
  const geography=new GeographyClient('https://geography.internal','t'.repeat(48),(async(url:URL,init:RequestInit)=>{
    seen.push({url,method:init.method!,body:typeof init.body==='string'?JSON.parse(init.body):init.body});return answer(url,init);}) as unknown as typeof fetch);
  const server=Fastify();
  server.addContentTypeParser('application/octet-stream',{parseAs:'buffer',bodyLimit:33_554_432},(_request,body,done)=>done(null,body));
  registerGeographyCatalogueRoutes(server,async(_request,reply,permission,operation)=>
    permissions.includes(permission)?operation({topomareUserId:person} as never):reply.code(403).send({error:'permission_denied'}),configured?geography:undefined);
  return {server,seen};
}
const json=(status:number,body:unknown)=>new Response(JSON.stringify(body),{status,headers:{'content-type':'application/json'}});

describe('geography catalogue routes',()=>{
  it('lets everyone in RockDev read regions, datasets and coverage',async()=>{
    const {server,seen}=harness(()=>json(200,{regions:[]}),['rockdev.view']);
    expect((await server.inject({method:'GET',url:'/v1/rockdev/geography/catalogue'})).json()).toEqual({regions:[]});
    await server.inject({method:'GET',url:'/v1/rockdev/geography/catalogue/regions/fixture-spain/datasets'});
    await server.inject({method:'GET',url:'/v1/rockdev/geography/catalogue/regions/fixture-spain/coverage'});
    await server.inject({method:'GET',url:`/v1/rockdev/geography/catalogue/datasets/${id}`});
    expect(seen.map(call=>[call.url.pathname,call.body])).toEqual([['/v1/rpc/catalogue.regions',{args:[]}],['/v1/rpc/catalogue.datasets',{args:['fixture-spain']}],
      ['/v1/rpc/catalogue.coverage',{args:['fixture-spain']}],['/v1/rpc/catalogue.dataset',{args:[id]}]]);
    // Administration is a separate permission: nothing reaches the catalogue without it.
    expect((await server.inject({method:'POST',url:'/v1/rockdev/geography/catalogue/operations',payload:{operation:'registrations',regionId:'fixture-spain'}})).statusCode).toBe(403);
    expect((await server.inject({method:'PUT',url:`/v1/rockdev/geography/catalogue/uploads/${id}/a.las?offset=0&final=1`,headers:{'content-type':'application/octet-stream'},payload:Buffer.from('x')})).statusCode).toBe(403);
    expect(seen).toHaveLength(4);
    expect((await server.inject({method:'GET',url:'/v1/rockdev/geography/catalogue/regions/..%2Fx/coverage'})).statusCode).toBeGreaterThanOrEqual(400);
  });
  it('adds the acting person itself and never takes one from the request',async()=>{
    const {server,seen}=harness(()=>json(200,{ok:true}));
    const send=(payload:unknown)=>server.inject({method:'POST',url:'/v1/rockdev/geography/catalogue/operations',payload:payload as object});
    await send({operation:'registration.start',registration:{requestId:id,regionId:'fixture-spain',kind:'GEOLOGY',access:{type:'UPLOAD',uploadId:id}}});
    await send({operation:'registration.declare',id,expectedRevision:2,declaration:{key:'geologia',title:'Geología',crs:'EPSG:25830'}});
    await send({operation:'registration.activate',id,expectedRevision:3,mutationId:id,detectors:['geology-interpretation']});
    await send({operation:'dataset.change',id,expectedRevision:4,mutationId:id,change:{action:'PAUSE'}});
    await send({operation:'region.install',configuration:{id:'fixture-spain'},mutationId:id});
    await send({operation:'region.retire',regionId:'fixture-spain',mutationId:id});
    await send({operation:'mount.list',mountId:'fixtures'});
    expect(seen.map(call=>[call.url.pathname,call.body])).toEqual([
      ['/v1/rpc/catalogue.registration.start',{args:[{requestId:id,regionId:'fixture-spain',kind:'GEOLOGY',access:{type:'UPLOAD',uploadId:id}},person]}],
      ['/v1/rpc/catalogue.registration.declare',{args:[id,2,{key:'geologia',title:'Geología',crs:'EPSG:25830'},person]}],
      ['/v1/rpc/catalogue.registration.activate',{args:[id,3,id,['geology-interpretation'],person]}],
      ['/v1/rpc/catalogue.dataset.change',{args:[id,4,{action:'PAUSE'},id,person]}],
      ['/v1/catalogue/regions',{configuration:{id:'fixture-spain'},actor:person,mutationId:id}],
      ['/v1/rpc/catalogue.region.retire',{args:['fixture-spain',person,id]}],
      ['/v1/rpc/catalogue.mount.list',{args:['fixtures',null]}]]);
    for(const refused of [{operation:'registration.activate',id,expectedRevision:3,mutationId:id,detectors:[],actor:id},{operation:'catalogue.regions'},{operation:'registration.declare',id,expectedRevision:0,declaration:{}},
      {operation:'registration.read',id:'x'}])expect(CatalogueOperationSchema.safeParse(refused).success).toBe(false);
    expect((await send({operation:'registration.activate',id,expectedRevision:3,mutationId:id,detectors:[],actor:id})).statusCode).toBeGreaterThanOrEqual(400);
    expect(seen).toHaveLength(7);
  });
  it('passes on the catalogue\'s refusal with its explanation, and nothing else of a failure',async()=>{
    const refused=harness(()=>json(422,{error:'dataset_invalid',detail:'The data lies outside the region when read as EPSG:25829.'}));
    const answer=await refused.server.inject({method:'POST',url:'/v1/rockdev/geography/catalogue/operations',payload:{operation:'registration.preview',id}});
    expect(answer.statusCode).toBe(422);expect(answer.json()).toEqual({error:'dataset_invalid',message:'The data lies outside the region when read as EPSG:25829.'});
    expect(answer.headers['cache-control']).toBe('private, no-store');
    const broken=harness(()=>json(500,{error:'internal',detail:'stack'}));
    expect((await broken.server.inject({method:'GET',url:'/v1/rockdev/geography/catalogue'})).statusCode).toBe(503);
    const absent=harness(()=>json(200,{}),undefined,false);
    expect((await absent.server.inject({method:'GET',url:'/v1/rockdev/geography/catalogue'})).json()).toMatchObject({error:'catalogue_unavailable'});
  });
  it('forwards file parts as bytes under a plain name and says where to resume',async()=>{
    const {server,seen}=harness(url=>url.searchParams.get('offset')==='5'?json(409,{error:'upload_out_of_order',detail:'Resume from the bytes already held.',held:3}):json(200,{complete:true,byteSize:3}));
    const put=(name:string,query:string,type='application/octet-stream')=>server.inject({method:'PUT',url:`/v1/rockdev/geography/catalogue/uploads/${id}/${name}?${query}`,headers:{'content-type':type},payload:Buffer.from([1,2,3])});
    expect((await put('geologia.shp','offset=0&final=1')).json()).toEqual({complete:true,byteSize:3});
    expect(seen[0]).toMatchObject({method:'PUT'});expect(seen[0]!.url.href).toBe(`https://geography.internal/v1/catalogue/uploads/${id}/geologia.shp?actor=${person}&offset=0&final=1`);
    expect(Buffer.from(seen[0]!.body as Uint8Array)).toEqual(Buffer.from([1,2,3]));
    const out=await put('geologia.shp','offset=5&final=1');expect(out.statusCode).toBe(409);expect(out.json()).toEqual({error:'upload_out_of_order',message:'Resume from the bytes already held.',held:3});
    for(const name of ['..%2Fescape.shp','.hidden.shp','a%20b.shp','a..b.shp'])expect((await put(name,'offset=0&final=1')).statusCode).toBeGreaterThanOrEqual(400);
    expect((await put('geologia.shp','offset=0&final=1&actor='+id)).statusCode).toBeGreaterThanOrEqual(400);
    expect(seen).toHaveLength(2);
  });
});

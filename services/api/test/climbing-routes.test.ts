import {describe,it,expect,vi} from 'vitest';
import Fastify from 'fastify';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {registerClimbingEditorRoutes} from '../src/rockdev/climbing-routes.js';

const credential=Buffer.from(JSON.stringify({kind:'BEARER',authorization:'Bearer synthetic-human'})).toString('base64url');
function fixture(status=200){
  const transport=vi.fn<typeof fetch>().mockResolvedValue(new Response(JSON.stringify({records:[],next:null}),{status,headers:{'content-type':'application/json'}}));
  const server=Fastify();
  registerClimbingEditorRoutes(server,new ClimbingClient('https://core.test','a'.repeat(43),transport),async(request,reply,work)=>
    request.headers.authorization==='Bearer synthetic-human'?work(credential):reply.code(401).send({error:'authentication_required'}));
  return {server,transport};
}
describe('editor climbing owner transport',()=>{
  it('requires the original human request and preserves the explicit archive selection',async()=>{
    const {server,transport}=fixture();try{
      expect((await server.inject({method:'GET',url:'/v1/rockdev/climbing/records'})).statusCode).toBe(401);expect(transport).not.toHaveBeenCalled();
      const response=await server.inject({method:'GET',url:'/v1/rockdev/climbing/records?includeArchived=false',headers:{authorization:'Bearer synthetic-human'}});
      expect(response.statusCode).toBe(200);expect(String(transport.mock.calls[0]![0])).not.toContain('includeArchived=true');
      expect(transport.mock.calls[0]![1]?.headers).toMatchObject({'x-topomare-climbing-credential':credential});
    }finally{await server.close();}
  });
  it('keeps owner conflicts explicit and never writes a separate local record',async()=>{
    const {server,transport}=fixture(409);try{
      const edit={mutationId:'00000000-0000-4000-8000-000000000001',expectedRevision:3,patch:{name:'Updated name'},reset:[]};
      const response=await server.inject({method:'PATCH',url:'/v1/rockdev/climbing/records/saved-alias',headers:{authorization:'Bearer synthetic-human'},payload:edit});
      expect(response.statusCode).toBe(409);expect(response.json()).toEqual({error:'climbing_conflict'});
      expect(JSON.parse(transport.mock.calls[0]![1]?.body as string)).toEqual(edit);
    }finally{await server.close();}
  });
  it('transports qualified information edits with the original revision and human credential',async()=>{
    const {server,transport}=fixture(409);try{
      const edit={mutationId:'00000000-0000-4000-8000-000000000002',expectedRevision:7,field:'INFORMATION',key:'descents',
        value:[{id:'exit',kind:'DOWNCLIMB',text:'Use the slab on the right.'}]};
      const url='/v1/rockdev/climbing/records/anti-social/fields';
      expect((await server.inject({method:'POST',url,payload:edit})).statusCode).toBe(401);
      expect(transport).not.toHaveBeenCalled();
      expect((await server.inject({method:'POST',url,payload:edit,headers:{authorization:'Bearer synthetic-human'}})).statusCode).toBe(409);
      expect(JSON.parse(transport.mock.calls[0]![1]?.body as string)).toEqual(edit);
      expect(transport.mock.calls[0]![1]?.headers).toMatchObject({'x-topomare-climbing-credential':credential});
      expect((await server.inject({method:'POST',url,payload:{...edit,value:[{...edit.value[0],kind:'FLY'}]},headers:{authorization:'Bearer synthetic-human'}})).statusCode).toBe(400);
      expect(transport).toHaveBeenCalledTimes(1);
    }finally{await server.close();}
  });
});

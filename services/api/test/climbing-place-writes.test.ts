import {describe,it,expect,vi} from 'vitest';
import {randomUUID} from 'node:crypto';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorPlacesIndex} from '@topomare/rockexplorer/climbing/editor-places';
import {ClimbingCommandBatchSchema} from '@topomare/rockexplorer/climbing/record-state';
import {ClimbingPlaces} from '../src/rockdev/climbing-places.js';
import {AccessService} from '../src/access-service.js';
import {createServer} from '../src/server.js';

function fixture(kind:ClimbingRecord['kind']='BOULDER'){
  let current:ClimbingRecord=ClimbingRecordSchema.parse({id:'canonical:physical',revision:8,kind,name:'Boulder',description:'',parentId:null,
    stage:'DEVELOPMENT_STARTED',visibility:'PUBLIC',generated:false,spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
    sources:[],characteristics:[],establishment:[],media:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
  let lost=false,allowed=true;const receipts=new Map<string,ClimbingRecord>();
  const transport=vi.fn<typeof fetch>(async(url,init)=>{
    if(!allowed)return Response.json({},{status:403});
    if(init?.method==='POST'){
      const envelope=JSON.parse(String(init.body));
      expect(envelope.contract).toBe('rocksuite.editor-command.v2');
      const batch=ClimbingCommandBatchSchema.parse(envelope.command),previous=receipts.get(batch.mutationId);
      if(previous)return Response.json({records:[previous],sequence:'12',replayed:true});
      const command=batch.commands[0]!;
      if(command.operation==='POSITION')current={...current,revision:9,spatial:{...current.spatial,point:command.position}};
      if(command.operation==='STAGE')current={...current,revision:9,stage:command.stage};
      receipts.set(batch.mutationId,current);
      if(lost){lost=false;throw new TypeError('Reply lost after commit');}
      return Response.json({records:[current],sequence:'12',replayed:false});
    }
    return Response.json(new ClimbingEditorPlacesIndex(new ClimbingExplorerIndex([{record:current,updatedAt:new Date().toISOString()}],new Map(),'12'))
      .detail(new URL(String(url)).searchParams.get('id')!));
  });
  const client=new ClimbingClient('https://owner.test','a'.repeat(43),transport);
  return {client,service:new ClimbingPlaces(client),transport,loseReply(){lost=true;},revoke(){allowed=false;}};
}
describe('existing place writes transport owner commands',()=>{
  it('offers positioning for rocks and a drawn boundary for containers',async()=>{
    for(const kind of ['REGION','AREA','SECTOR'] as const){
      const owner=fixture(kind),detail=await owner.service.detail('credential','canonical:physical');
      expect(detail.capabilities.geometry.transport).toBe('DIRECT');
      expect(detail.capabilities.position.transport).toBe('BLOCKED');
      expect(owner.transport.mock.calls.every(([,init])=>init?.method!=='POST')).toBe(true);
    }
    for(const kind of ['BOULDER','CLIFF'] as const){
      const detail=await fixture(kind).service.detail('credential','canonical:physical');
      expect(detail.capabilities.position.transport).toBe('DIRECT');
      expect(detail.capabilities.geometry.transport).toBe('BLOCKED');
    }
  });
  it('sends a drawn boundary and its return to the members as the owner geometry command',async()=>{
    const owner=fixture('SECTOR'),commands=()=>owner.transport.mock.calls.filter(([,init])=>init?.method==='POST')
      .map(([,init])=>JSON.parse(String(init!.body)).command.commands[0]);
    const footprint={type:'Polygon' as const,coordinates:[[[-8,40],[-7.99,40],[-7.99,40.01],[-8,40.01],[-8,40]]]};
    const basis={expectedAggregateRevision:8,expectedGeometryRevision:8};
    await owner.service.geometry('credential','canonical:physical',{...basis,mutationId:randomUUID(),
      labelPoint:{type:'Point',coordinates:[-7.995,40.005]},footprint,reason:'Boundary drawn in Explore'});
    await owner.service.geometry('credential','canonical:physical',{...basis,mutationId:randomUUID(),automatic:true,reason:'Back to members'});
    expect(commands()).toEqual([
      {operation:'GEOMETRY',id:'canonical:physical',expectedRevision:8,point:{type:'Point',coordinates:[-7.995,40.005]},footprint},
      {operation:'GEOMETRY',id:'canonical:physical',expectedRevision:8,point:null,footprint:null}]);
    // The reset carries no outline; an outline smuggled beside it is refused before the owner is asked.
    expect(()=>owner.service.geometry('credential','canonical:physical',{...basis,mutationId:randomUUID(),automatic:true,reason:'x',footprint})).toThrow(/footprint/);
    expect(commands()).toHaveLength(2);
  });
  it('lets the owner authorize its direct bridge and forwards a denial without consulting native route grants',async()=>{
    const transport=vi.fn<typeof fetch>().mockResolvedValue(Response.json({},{status:403})),authorize=vi.fn(()=>{throw Error('Duplicate native authorization');}),
      query=vi.fn(()=>{throw Error('Native record lookup');});
    const server=createServer({pool:{query} as never,access:new AccessService({authorize}),
      sharedClimbing:new ClimbingClient('https://owner.test','a'.repeat(43),transport),catalogProposals:{} as never,catalogEvidenceToken:'fixture-only',logger:false});
    try{
      const url='/v1/rockdev/climbing/records/canonical%3Aphysical';
      expect((await server.inject({method:'GET',url})).statusCode).toBe(401);expect(transport).not.toHaveBeenCalled();
      const payload={mutationId:randomUUID(),expectedRevision:8,patch:{},reset:['name']};
      expect((await server.inject({method:'PATCH',url,headers:{authorization:'Bearer original-human'},payload})).statusCode).toBe(403);
      expect(JSON.parse(String(transport.mock.calls[0]![1]!.body))).toEqual(payload);
      expect(JSON.parse(Buffer.from(new Headers(transport.mock.calls[0]![1]!.headers).get('x-topomare-climbing-credential')!,'base64url').toString()))
        .toEqual({kind:'BEARER',authorization:'Bearer original-human'});
      expect(authorize).not.toHaveBeenCalled();expect(query).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it('retries the exact saved position after a lost acknowledgement without reading and rebasing it',async()=>{
    const owner=fixture(),request={mutationId:randomUUID(),expectedAggregateRevision:8,expectedGeometryRevision:4,positionSource:'GPS' as const,
      location:{type:'Point' as const,coordinates:[-8,40] as [number,number]},accuracyMetres:80,observedAt:'2026-11-06T08:00:00Z'};
    owner.loseReply();await expect(owner.service.position('credential','canonical:physical',request)).rejects.toMatchObject({status:503});
    const replay=await owner.service.position('credential','canonical:physical',request);
    expect(replay).toMatchObject({replayed:true,place:{placeId:'canonical:physical',aggregateRevision:9}});
    const writes=owner.transport.mock.calls.filter(([,init])=>init?.method==='POST');
    expect(writes[0]![1]?.body).toBe(writes[1]![1]?.body);
    expect(JSON.parse(String(writes[0]![1]?.body)).command.commands[0]).toMatchObject({operation:'POSITION',expectedRevision:8,horizontalUncertaintyMetres:80,method:'GPS'});
  });
  it('routes the existing position and stage URLs with opaque IDs and original authorization, without native SQL',async()=>{
    const owner=fixture(),query=vi.fn(()=>{throw Error('Native write attempted');}),actor={topomareUserId:randomUUID(),displayName:'Test',credentialKind:'BEARER' as const,
      providerDecisionId:randomUUID(),providerDecisionSha256:'a'.repeat(64)};
    const server=createServer({pool:{query} as never,access:new AccessService({authorize:vi.fn(async()=>actor)}),sharedClimbing:owner.client,
      featureFlags:{spatialEpoch:true} as never,catalogProposals:{} as never,catalogEvidenceToken:'fixture-only',logger:false});
    try{
      const headers={authorization:'Bearer original-human'};
      const positioned=await server.inject({method:'POST',url:'/v4/rockdev/places/canonical%3Aphysical/position',headers,payload:{
        mutationId:randomUUID(),expectedAggregateRevision:8,expectedGeometryRevision:8,positionSource:'MANUAL',location:{type:'Point',coordinates:[-8,40]}}});
      expect(positioned.statusCode).toBe(200);expect(positioned.json().place.record.id).toBe('canonical:physical');
      const stage=await server.inject({method:'POST',url:'/v4/rockdev/places/canonical%3Aphysical/transitions',headers,payload:{
        mutationId:randomUUID(),expectedAggregateRevision:9,lifecycle:'SCOUTED'}});
      expect(stage.statusCode).toBe(200);expect(stage.json().place.lifecycle).toBe('SCOUTED');
      for(const [,init] of owner.transport.mock.calls)expect(JSON.parse(Buffer.from(new Headers(init?.headers)
        .get('x-topomare-climbing-credential')!,'base64url').toString())).toEqual({kind:'BEARER',authorization:'Bearer original-human'});
      owner.revoke();
      expect((await server.inject({method:'DELETE',url:'/v4/rockdev/places/canonical%3Aphysical',headers,
        payload:{mutationId:randomUUID(),expectedAggregateRevision:9}})).statusCode).toBe(403);
      expect(query).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
});

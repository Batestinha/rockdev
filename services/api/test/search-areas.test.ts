import Fastify from 'fastify';
import {describe,expect,it,vi} from 'vitest';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {registerSearchAreaRoutes,SearchAreas,SearchAreaExplorationRequestSchema} from '../src/rockdev/search-areas.js';
import type {DatabasePool} from '../src/database.js';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';

const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
// A square of about 111 m × 85 m, moved east by `east` thousandths of a degree.
const square=(east:number)=>({type:'Polygon' as const,coordinates:[[[-8+east/1000,40],[-7.999+east/1000,40],[-7.999+east/1000,40.001],[-8+east/1000,40.001],[-8+east/1000,40]]]});
const area=(n:number,over:Partial<ClimbingRecord>&{searchArea?:unknown}={}):ClimbingRecord=>ClimbingRecordSchema.parse({id:uuid(n),revision:3,kind:'SEARCH_AREA',name:'Area '+n,description:'',parentId:null,
  stage:'DEVELOPMENT_STARTED',visibility:'PUBLIC',generated:false,spatial:{point:{type:'Point',coordinates:[-7.9995+n/1000,40.0005]},footprint:square(n),horizontalUncertaintyMetres:null,precision:'UNKNOWN',evidenceIds:[]},
  sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null,searchArea:{target:'BOULDER'},...over});
const when='2026-12-20T10:00:00.000Z';
const half={type:'Polygon' as const,coordinates:[[[-7.998,40],[-7.9975,40],[-7.9975,40.001],[-7.998,40.001],[-7.998,40]]]};
const records=[
  area(1),
  area(2,{searchArea:{target:'BOULDER',exploration:{revision:1,discoveries:[{placeId:uuid(90),placeKind:'BOULDER',placeRevision:1,mutationId:uuid(91),discoveredAt:when},
    {placeId:uuid(92),placeKind:'BOULDER',placeRevision:1,mutationId:uuid(93),discoveredAt:when}],
    searched:[{id:uuid(94),whole:false,geometry:half,actorId:'user:a',searchedAt:when,recordedAt:when,mutationId:uuid(95),revision:1}]}}}),
  area(3,{stage:'BUSTED'}),
  area(4,{searchArea:{target:'CLIFF',exploration:{revision:1,discoveries:[],searched:[{id:uuid(96),whole:true,geometry:null,actorId:'user:a',searchedAt:when,recordedAt:when,mutationId:uuid(97),revision:1}],
    completion:{mutationId:uuid(98),actorId:'user:a',completedAt:when}}}}),
  area(5,{searchArea:{target:'BOULDER',consumption:{outcome:'SUCCEEDED',placeId:uuid(99),placeKind:'BOULDER',placeRevision:1,mutationId:uuid(89),consumedAt:when}}}),
];
const pool=(rows:unknown[])=>({query:vi.fn(async()=>({rows:rows.map(record=>({record,updated_at:new Date(when)}))}))}) as unknown as DatabasePool;

describe('search areas',()=>{
  it('lists open areas by default and busted and completed areas only when each is asked for',async()=>{
    const areas=new SearchAreas(pool([...records,{kind:'SEARCH_AREA',from:'a later version'}]));
    const names=async(query:Record<string,string>)=>(await areas.list(query)).areas.map(found=>found.name);
    expect(await names({})).toEqual(['Area 1','Area 2']);
    expect(await names({busted:'true'})).toEqual(['Area 1','Area 2','Area 3']);
    expect(await names({completed:'true'})).toEqual(['Area 1','Area 2','Area 4','Area 5']);
    expect(await names({busted:'true',completed:'true'})).toHaveLength(5);
    expect((await areas.list({})).unreadable).toBe(1);
    // Only what lies in the view.
    expect(await names({west:'-7.9978',south:'39.9',east:'-7.9972',north:'40.1',busted:'true'})).toEqual(['Area 2']);
    expect(await names({west:'170',south:'39.9',east:'-7.9985',north:'40.1'})).toEqual(['Area 1']);
    await expect(areas.list({west:'1'})).rejects.toThrow();
  });
  it('keeps discoveries and searched ground apart, and says unknown where nobody recorded any',async()=>{
    const page=await new SearchAreas(pool(records)).list({busted:'true',completed:'true'}),[one,two,three,four,five]=page.areas;
    expect(one).toMatchObject({state:'OPEN',target:'BOULDER',exploration:{discoveries:0,searched:{share:null,squareMetres:null,patches:0}}});
    expect(one!.exploration.searched.areaSquareMetres).toBeGreaterThan(9000);
    expect(two).toMatchObject({state:'OPEN',exploration:{discoveries:2,placeIds:[uuid(90),uuid(92)],searched:{patches:1}}});
    expect(two!.exploration.searched.share).toBeCloseTo(0.5,3);
    expect(two!.searchedGround).toMatchObject([{id:uuid(94),whole:false,actor:'user:a',explorationRevision:1}]);
    expect(three).toMatchObject({state:'BUSTED',closedByFirstFind:false,exploration:{discoveries:0,searched:{share:null}}});
    expect(three!.footprint).toEqual(square(3));
    expect(four).toMatchObject({state:'COMPLETED',target:'CLIFF',closedByFirstFind:false,exploration:{searched:{share:1,patches:1}}});
    expect(five).toMatchObject({state:'COMPLETED',closedByFirstFind:true,exploration:{discoveries:1,searched:{share:null}}});
  });
  it('sends an exploration step to the owner with the person\'s own credential and nothing invented',async()=>{
    const record=records[1]!,batch=vi.fn(async()=>({records:[record],replayed:false,sequence:'12'}));
    const editorPlace=vi.fn(async()=>{throw Object.assign(Error('stop here'),{sent:true});});
    const areas=new SearchAreas(pool([]),{batch,editorPlace} as unknown as ClimbingClient);
    const body={mutationId:uuid(1),expectedAggregateRevision:3,action:{type:'SEARCHED_WHOLE',patchId:uuid(2),searchedAt:null}};
    await expect(areas.explore('credential',record.id,body)).rejects.toMatchObject({sent:true});
    expect(batch).toHaveBeenCalledWith('credential',{mutationId:uuid(1),commands:[{operation:'SEARCH_AREA_EXPLORATION',id:record.id,expectedRevision:3,action:body.action}]});
    expect(SearchAreaExplorationRequestSchema.safeParse({...body,action:{type:'DISCOVERED',placeId:uuid(3)}}).success).toBe(false);
    expect(SearchAreaExplorationRequestSchema.safeParse({...body,actor:'someone'}).success).toBe(false);
    await expect(new SearchAreas(pool([])).explore('credential',record.id,body)).rejects.toMatchObject({statusCode:503});
  });
  it('lets everyone in RockDev read search areas and asks contributors for exploration steps',async()=>{
    const list=vi.fn(async()=>({ok:true})),explore=vi.fn(async()=>({ok:true}));
    const serve=(permissions:string[])=>{const server=Fastify();
      registerSearchAreaRoutes(server,async(_request,reply,permission,operation)=>permissions.includes(permission)?operation({} as never):reply.code(403).send({error:'permission_denied'}),
        {list,explore} as unknown as SearchAreas,()=>'credential',(error,reply)=>reply.code(409).send({error:String((error as Error).message)}));return server;};
    const reader=serve(['rockdev.view']);
    const read=await reader.inject({method:'GET',url:'/v1/rockdev/search-areas?busted=true'});
    expect(read.statusCode).toBe(200);expect(read.headers['cache-control']).toBe('private, no-store');expect(list).toHaveBeenCalledWith({busted:'true'});
    expect((await reader.inject({method:'POST',url:`/v1/rockdev/search-areas/${uuid(2)}/exploration`,payload:{}})).statusCode).toBe(403);
    const contributor=serve(['rockdev.location.create']);
    expect((await contributor.inject({method:'POST',url:`/v1/rockdev/search-areas/${uuid(2)}/exploration`,payload:{a:1}})).statusCode).toBe(200);
    expect(explore).toHaveBeenCalledWith('credential',uuid(2),{a:1});
    explore.mockRejectedValueOnce(Error('A busted search area stays busted'));
    expect((await contributor.inject({method:'POST',url:`/v1/rockdev/search-areas/${uuid(2)}/exploration`,payload:{}})).json()).toEqual({error:'A busted search area stays busted'});
    expect((await contributor.inject({method:'GET',url:'/v1/rockdev/search-areas'})).statusCode).toBe(403);
  });
});

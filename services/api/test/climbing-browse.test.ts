import {afterEach,describe,it,expect,vi} from 'vitest';
import {createHash,randomUUID} from 'node:crypto';
import {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorBrowseIndex,EditorBrowseCursorError} from '@topomare/rockexplorer/climbing/editor-browse';
import {RockdevBrowseQueryV2Schema,type RockdevBrowseNodeV2} from '@topomare/rockdev-contracts';
import {ClimbingBrowse} from '../src/rockdev/climbing-browse.js';
import {RockdevBrowseV2Service} from '../src/rockdev/browse-v2-service.js';
import {AccessService} from '../src/access-service.js';
import {createServer} from '../src/server.js';

const hash=(v:unknown)=>createHash('sha256').update(JSON.stringify(v)).digest('hex');
const actor={topomareUserId:randomUUID(),displayName:'Fixture',credentialKind:'BEARER' as const,
  providerDecisionId:randomUUID(),providerDecisionSha256:'a'.repeat(64)};
function record(id:string,name:string):ClimbingRecord{
  return ClimbingRecordSchema.parse({id,revision:1,kind:'REGION',name,parentId:null,description:'',visibility:'MEMBERS',stage:'SCOUTED',generated:false,
    spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
    sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
}
function fixture(){
  let epoch=hash('first snapshot'),allowed=true;
  const records=[record('canonical:first','Owner first'),record('canonical:last','Owner last')];
  const transport=vi.fn<typeof fetch>().mockImplementation(async(input)=>{
    if(!allowed)return Response.json({},{status:403});
    const query=Object.fromEntries(new URL(String(input)).searchParams);
    const entries=records.map((record,i)=>({record,updatedAt:`2026-11-06T0${3-i*2}:00:00.000Z`}));
    try{return Response.json(new ClimbingEditorBrowseIndex(new ClimbingExplorerIndex(entries,new Map(),epoch)).page(query,hash));}
    catch(error){if(error instanceof EditorBrowseCursorError)return Response.json({},{status:409});throw error;}
  });
  return {client:new ClimbingClient('https://owner.test','a'.repeat(43),transport),transport,
    change(){epoch=hash('later snapshot');},revoke(){allowed=false;}};
}
const emptyNativePage=(mode:'TREE'|'FLAT',nodes:RockdevBrowseNodeV2[]=[],nextCursor:string|null=null)=>({
  schemaVersion:2 as const,contract:'topomare.rockdev.browse-page.v2' as const,mode,nodes,nextCursor,filterCatalogVersion:1 as const});
afterEach(()=>vi.restoreAllMocks());
describe('existing editor inventory uses its climbing owner',()=>{
  it('routes both existing HTTP reads with the original human credential and never rewrites owner names from local tables',async()=>{
    const owner=fixture(),query=vi.fn(()=>{throw Error('No local climbing SQL');}),native=vi.spyOn(RockdevBrowseV2Service.prototype,'page');
    const server=createServer({pool:{query} as never,access:new AccessService({authorize:vi.fn(async()=>actor)}),
      sharedClimbing:owner.client,catalogProposals:{} as never,catalogEvidenceToken:'fixture-only',logger:false});
    try{
      for(const path of ['/v7/rockdev/browse','/v7/rockdev/search']){
        const reply=await server.inject({method:'GET',url:path+'?records=PLACES&stage=SCOUTED',
          headers:{authorization:'Bearer original-human','x-rockdev-name-language':'pt'}});
        expect(reply.statusCode).toBe(200);expect(reply.json().nodes.map((n:RockdevBrowseNodeV2)=>n.name)).toEqual(['Owner first','Owner last']);
        const headers=new Headers(owner.transport.mock.calls.at(-1)![1]?.headers);
        expect(JSON.parse(Buffer.from(headers.get('x-topomare-climbing-credential')!,'base64url').toString())).toEqual({kind:'BEARER',authorization:'Bearer original-human'});
      }
      owner.revoke();
      const denied=await server.inject({method:'GET',url:'/v7/rockdev/browse?records=PLACES',headers:{authorization:'Bearer original-human'}});
      expect(denied.statusCode).toBe(403);expect(native).not.toHaveBeenCalled();expect(query).not.toHaveBeenCalled();
    }finally{await server.close();}
  });
  it('keeps only the specialist candidate branch in the native reader',async()=>{
    const owner=fixture(),native=new RockdevBrowseV2Service({} as never),read=vi.spyOn(native,'page').mockResolvedValue(emptyNativePage('TREE'));
    await new ClimbingBrowse(owner.client,native).page('credential',{records:'CANDIDATES'});
    expect(read).toHaveBeenCalledWith(expect.objectContaining({records:'CANDIDATES'}));expect(owner.transport).not.toHaveBeenCalled();
  });
  it('merges legacy mixed inventory pages without skipping either owner stream and rejects a changed snapshot',async()=>{
    const owner=fixture(),native=new RockdevBrowseV2Service({} as never),ids=[randomUUID(),randomUUID()];
    const nodes:RockdevBrowseNodeV2[]=ids.map((id,i)=>({nodeId:'candidate:'+id,parentNodeId:'branch:candidates',kind:'CANDIDATE',name:'Candidate '+i,
      path:[{nodeId:'branch:candidates',name:'Candidate review',kind:'BRANCH'},{nodeId:'candidate:'+id,name:'Candidate '+i,kind:'CANDIDATE'}],
      placeId:null,candidateId:id,photoId:null,problemId:null,mapPlaceId:null,stage:'UNREVIEWED',archiveState:'ACTIVE',
      lastEditedAt:`2026-11-06T0${4-i*2}:00:00.000Z`,grade:null,description:null,characteristics:[],matched:true,hasChildren:false}));
    vi.spyOn(native,'page').mockImplementation(async raw=>{
      const query=RockdevBrowseQueryV2Schema.parse(raw);expect(query.records).toBe('CANDIDATES');
      const after=query.cursor?JSON.parse(Buffer.from(query.cursor,'base64url').toString()).after:null;
      const offset=after?nodes.findIndex(n=>n.nodeId===after)+1:0,rows=nodes.slice(offset,offset+query.limit);
      return emptyNativePage(query.mode,rows,offset+rows.length<nodes.length?native.cursorAfter(query,rows.at(-1)!.nodeId):null);
    });
    const service=new ClimbingBrowse(owner.client,native),query={records:'ALL',sort:'LAST_EDIT_DESC',limit:2},first=await service.page('credential',query);
    expect(first.nodes.map(n=>n.nodeId)).toEqual(['candidate:'+ids[0],'place:canonical:first']);
    expect(first.nextCursor!.length).toBeLessThanOrEqual(512);
    const second=await service.page('credential',{...query,cursor:first.nextCursor});
    expect(second.nodes.map(n=>n.nodeId)).toEqual(['candidate:'+ids[1],'place:canonical:last']);expect(second.nextCursor).toBeNull();
    await expect(service.page('credential',{...query,q:'changed',cursor:first.nextCursor})).rejects.toMatchObject({code:'invalid_cursor'});
    owner.change();
    await expect(service.page('credential',{...query,cursor:first.nextCursor})).rejects.toMatchObject({status:409});
  });
});

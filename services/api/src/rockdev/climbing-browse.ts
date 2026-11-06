import {createHash} from 'node:crypto';
import {deflateRawSync,inflateRawSync} from 'node:zlib';
import {z} from 'zod';
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {compareEditorBrowseNodes} from '@topomare/rockexplorer/climbing/editor-browse';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {RockdevBrowsePageV2Schema,RockdevBrowseQueryV2Schema,type RockdevBrowseNodeV2} from '@topomare/rockdev-contracts';
import {RockdevBrowseV2Service} from './browse-v2-service.js';
import {RockdevBrowseError} from './browse-service.js';

const Saved=z.object({version:z.literal(1),scope:z.string().regex(/^[a-f0-9]{64}$/u),epoch:z.string().max(128),
  owner:z.string().max(512),candidate:z.string().regex(/^candidate:[a-f0-9-]{36}$/u).nullable()}).strict();
const hash=(value:unknown)=>createHash('sha256').update(canonicalValue(value)).digest('hex');
/** Canonical inventory comes directly from the owner on every request. The
 * remaining native branch contains only unreviewed scanner candidates. */
export class ClimbingBrowse{
  constructor(private readonly owner:ClimbingClient,private readonly native:RockdevBrowseV2Service){}
  async page(credential:string,raw:unknown,placesOnly=false){
    const query=RockdevBrowseQueryV2Schema.parse(raw),{cursor,...scope}=query;
    if(query.records==='CANDIDATES'||query.parentNodeId==='branch:candidates')
      return this.native.page({...query,records:'CANDIDATES'});
    const response=(nodes:RockdevBrowseNodeV2[],nextCursor:string|null)=>RockdevBrowsePageV2Schema.parse({
      schemaVersion:2,contract:'topomare.rockdev.browse-page.v2',mode:query.mode,nodes,nextCursor,filterCatalogVersion:1});
    if(query.records==='PLACES'){
      const page=await this.owner.editorBrowse(credential,{...query,...(placesOnly?{placesOnly:true,landmarks:'INCLUDE'}:{})});return response(page.nodes,page.nextCursor);
    }
    let saved:z.infer<typeof Saved>|undefined;
    if(cursor){try{
      if(!cursor.startsWith('shared.'))throw Error();
      saved=Saved.parse(JSON.parse(inflateRawSync(Buffer.from(cursor.slice(7),'base64url'),{maxOutputLength:4096}).toString('utf8')));
      if(saved.scope!==hash([scope,placesOnly]))throw Error();
    }catch{throw new RockdevBrowseError('invalid_cursor','Browse cursor does not belong to these filters');}}
    const ownerQuery={...scope,records:'PLACES' as const,...(placesOnly?{placesOnly:true as const,landmarks:'INCLUDE' as const}:{}),...(saved?{cursor:saved.owner}:{})},
      candidateQuery={...scope,records:'CANDIDATES' as const,...(saved?.candidate?
        {cursor:this.native.cursorAfter({...scope,records:'CANDIDATES'},saved.candidate)}:{})};
    const core=await this.owner.editorBrowse(credential,ownerQuery);
    if(saved&&core.revision!==saved.epoch)throw new ClimbingTransportError(409,'climbing_conflict');
    const candidates=await this.native.page(candidateQuery);
    const combined=[...core.nodes.map(node=>({node,owner:true})),...candidates.nodes.map(node=>({node,owner:false}))]
      .sort((a,b)=>compareEditorBrowseNodes(a.node,b.node,query.sort)).slice(0,query.limit);
    const ownerCount=combined.filter(row=>row.owner).length,candidateRows=combined.filter(row=>!row.owner);
    const more=ownerCount<core.nodes.length||core.nextCursor!==null||candidateRows.length<candidates.nodes.length||candidates.nextCursor!==null;
    const next=more?'shared.'+deflateRawSync(Buffer.from(JSON.stringify(Saved.parse({version:1,scope:hash([scope,placesOnly]),epoch:core.revision,
      owner:ownerCount?core.continuations[ownerCount-1]:core.startCursor,
      candidate:candidateRows.length?candidateRows.at(-1)!.node.nodeId:saved?.candidate??null})))).toString('base64url'):null;
    return response(combined.map(row=>row.node),next);
  }
}

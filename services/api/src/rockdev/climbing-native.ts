import {createHash} from 'node:crypto';
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {problemCreationRecord} from '@topomare/rockexplorer/climbing/problem-command';
import type {DatabasePool} from '../database.js';
import {ClimbingCache} from './climbing-cache.js';
import {climbingActorCredential} from './climbing-actor.js';

function problemId(actor:string,mutation:string){
  const h=createHash('sha256').update('rockdev:climbing-problem:'+actor+':'+mutation).digest('hex');
  return `${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
}
/** Native services may bind artifacts to owner records; they never author a
 * second place or problem. The source worker can bind retained evidence only. */
export class ClimbingNative{
  constructor(private readonly pool:DatabasePool,readonly owner:ClimbingClient,
    private readonly cache?:Pick<ClimbingCache,'poll'>,private readonly sourceActor?:string){}
  async cached(id:string){
    const row=(await this.pool.query(`SELECT core.record,core.available FROM rockdev.climbing_cache core
      CROSS JOIN rockdev.climbing_cache_state state WHERE state.singleton AND state.configured AND state.ready
      AND state.refreshed_at>clock_timestamp()-interval '60 seconds' AND (core.id=$1 OR $1=ANY(core.aliases)) LIMIT 1`,[id])).rows[0];
    if(!row)throw new ClimbingTransportError(503,'climbing_replica_pending');
    return {record:ClimbingRecordSchema.parse(row.record),available:row.available as boolean};
  }
  async refresh(record:ClimbingRecord){
    for(let attempt=0;attempt<5;attempt++){
      const current=await this.cached(record.id).catch(()=>undefined);
      if(current&&current.record.revision>=record.revision)return current.record;
      if(!this.cache)break;
      await this.cache.poll();
    }
    throw new ClimbingTransportError(503,'climbing_replica_pending');
  }
  async record(actor:string,id:string,includeArchived=false){
    if(actor===this.sourceActor){
      const value=await this.cached(id);
      if(!includeArchived&&(value.record.stage==='ARCHIVED'||value.record.review!=='PENDING'&&!value.available))throw new ClimbingTransportError(404,'climbing_unavailable');
      return value.record;
    }
    const credential=climbingActorCredential(actor),record=includeArchived?await this.owner.editorRecord(credential,id):await this.owner.record(credential,id);
    await this.refresh(record);return record;
  }
  async photo(actor:string,photoId:string,includeArchived=false){
    const row=(await this.pool.query(`SELECT s.boulder_id FROM rockdev.protected_photos p
      JOIN rockdev.photo_submissions s ON s.id=p.submission_id WHERE p.id=$1`,[photoId])).rows[0];
    if(!row)throw new ClimbingTransportError(404,'climbing_unavailable');
    return this.record(actor,row.boulder_id,includeArchived);
  }
  async drawing(actor:string,drawingId:string,includeArchived=false){
    const row=(await this.pool.query('SELECT photo_id FROM rockdev.drawing_documents WHERE id=$1',[drawingId])).rows[0];
    if(!row)throw new ClimbingTransportError(404,'climbing_unavailable');
    return this.photo(actor,row.photo_id,includeArchived);
  }
  async line(actor:string,lineId:string,includeArchived=false){
    const row=(await this.pool.query('SELECT canonical_problem_id,drawing_document_id FROM rockdev.topo_lines WHERE id=$1',[lineId])).rows[0];
    if(!row?.canonical_problem_id)throw new ClimbingTransportError(404,'climbing_unavailable');
    return this.record(actor,row.canonical_problem_id,includeArchived);
  }
  async problemLifecycle(actor:string,id:string,input:{mutationId:string;expectedLifecycleRevision?:number|undefined;reason:string},action:'ARCHIVE'|'RESTORE'){
    if(input.expectedLifecycleRevision===undefined)throw new ClimbingTransportError(409,'climbing_revision_required');
    const receipt=await this.owner.batch(climbingActorCredential(actor),{mutationId:input.mutationId,reason:input.reason,commands:[{
      operation:'PROBLEM_LIFECYCLE',id,expectedRevision:input.expectedLifecycleRevision,action}]});
    return receipt.records[0]!;
  }
  async mediaPlaces(actor:string,placeId:string,includeArchived:boolean){
    const place=await this.record(actor,placeId,includeArchived);
    if(['BOULDER','CLIFF','ROUTE'].includes(place.kind))return {kind:'BOULDER' as const,ids:[place.id],available:place.stage!=='ARCHIVED'};
    if(!['SECTOR','AREA','REGION'].includes(place.kind))throw new ClimbingTransportError(404,'climbing_unavailable');
    const ids:string[]=[place.id];let cursor:string|undefined;
    do{
      const page=await this.owner.editorBrowse(climbingActorCredential(actor),{mode:'TREE',parentNodeId:'place:'+place.id,
        archive:includeArchived?'ALL':'ACTIVE',includeBusted:true,limit:100,...(cursor?{cursor}:{})});
      ids.push(...page.nodes.filter(node=>['BOULDER','CLIFF','ROUTE'].includes(node.kind)&&(node.problemId||node.placeId)).map(node=>node.kind==='ROUTE'?node.problemId!:node.placeId!));cursor=page.nextCursor??undefined;
      if(ids.length>2000)throw new ClimbingTransportError(400,'media_scope_too_large');
    }while(cursor);
    return {kind:'SECTOR' as const,ids,available:place.stage!=='ARCHIVED'};
  }
  async createProblem(actor:string,parentId:string,input:Parameters<typeof problemCreationRecord>[2]){
    if(actor===this.sourceActor)throw new ClimbingTransportError(403,'source_cannot_author_problem');
    const receipt=await this.owner.create(climbingActorCredential(actor),input.mutationId,
      problemCreationRecord(problemId(actor,input.mutationId),parentId,input));
    await this.refresh(receipt.record);return receipt.record;
  }
}

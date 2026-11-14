import {createHash} from 'node:crypto';
import {DiscoveryPlaceReviewRequestSchema,type DiscoveryCandidate} from '@topomare/rockdev-contracts';
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {ClimbingEditorPlaceMutationSchema} from '@topomare/rockexplorer/climbing/editor-places';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {placeCreationRecord} from '@topomare/rockexplorer/climbing/place-command';
import {opportunityDefinition} from '@topomare/rockexplorer/climbing/place-domain';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {BustOpportunityRequestSchema,retainOpportunityConsumption} from './opportunity-consumption.js';
import type {DatabasePool} from '../database.js';

/** A negative lead decision never creates a climbing place. Direct conversion is an idempotent owner command. */
export async function reviewOpportunity(pool:DatabasePool,owner:ClimbingClient,credential:string,actor:string,candidate:DiscoveryCandidate,raw:unknown){
  const busted=BustOpportunityRequestSchema.safeParse(raw),request=busted.success?busted.data:DiscoveryPlaceReviewRequestSchema.parse(raw);
  const definition=opportunityDefinition(candidate.candidateKind),negative='outcome' in request;
  if(!negative&&(definition.scope!=='DIRECT'||request.lifecycle!=='POTENTIAL_UNVISITED'))throw new ClimbingTransportError(400,'direct_opportunity_conversion_required');
  const hash=(value:unknown)=>createHash('sha256').update(canonicalValue(value)).digest('hex'),signature=hash({actor,candidateId:candidate.candidateId,request});
  const h=hash(['rockdev:opportunity',candidate.objectId]),id=`${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
  const c=await pool.connect();let record:ClimbingRecord;
  try{
    await c.query('BEGIN');await c.query("SET LOCAL statement_timeout='15s'");
    await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['opportunity:'+candidate.objectId]);
    const prior=(await c.query('SELECT * FROM rockdev.opportunity_consumptions WHERE object_id=$1',[candidate.objectId])).rows[0];
    if(prior&&(prior.request_id!==request.requestId||prior.outcome!==(negative?'BUSTED':'SUCCEEDED')))throw new ClimbingTransportError(409,'opportunity_already_consumed');
    const intent=(await c.query('SELECT request_sha256,record FROM rockdev.opportunity_conversion_intents WHERE object_id=$1',[candidate.objectId])).rows[0];
    if(intent&&intent.request_sha256!==signature)throw new ClimbingTransportError(409,'opportunity_conversion_pending');
    if(!prior&&!intent){
      const current=(await c.query('SELECT kind,coalesce(revision,0)::int revision FROM rockdev.discovery_effective_candidate_read(ARRAY[$1::uuid])',[candidate.objectId])).rows[0];
      if(candidate.superseded||!current||current.kind!==candidate.candidateKind||current.revision!==request.expectedObservationRevision)throw new ClimbingTransportError(409,'candidate_changed');
    }
    if(negative){
      const receipt=await retainOpportunityConsumption(c,candidate,'BUSTED',null,actor,request.requestId,signature);await c.query('COMMIT');return receipt;
    }
    if(intent)record=ClimbingRecordSchema.parse(intent.record);
    else{
      if(definition.target==='CLIFF'){
        if(!request.parentId)throw new ClimbingTransportError(400,'cliff_sector_required');
        const parent=await owner.editorRecord(credential,request.parentId);
        if(parent.kind!=='SECTOR'||parent.stage==='ARCHIVED')throw new ClimbingTransportError(400,'cliff_sector_required');
        record=ropedCreationRecord(id,'CLIFF',parent.id,request.name);
        record.spatial={point:candidate.location,footprint:null,precision:'APPROXIMATE',horizontalUncertaintyMetres:null,evidenceIds:[]};
      }else record=placeCreationRecord({operation:'CREATE_PLACE',id,kind:'BOULDER',name:request.name,description:'',parentId:null,expectedParentRevision:null,
        position:candidate.location,horizontalUncertaintyMetres:null,method:'MANUAL',observedAt:null,radiusMetres:null});
      await c.query(`INSERT INTO rockdev.opportunity_conversion_intents(object_id,candidate_id,request_id,request_sha256,actor_id,record,evidence)
        VALUES($1,$2,$3,$4,$5,$6,$7)`,[candidate.objectId,candidate.candidateId,request.requestId,signature,actor,JSON.stringify(record),JSON.stringify(candidate)]);
    }
    await c.query('COMMIT');
    const receipt=await owner.batch(credential,{mutationId:request.requestId,reason:`Convert direct ${definition.target.toLowerCase()} opportunity ${candidate.objectId}`,commands:[{operation:'CREATE',record}]});
    const detail=await owner.editorPlace(credential,id);
    await c.query('BEGIN');await c.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['opportunity:'+candidate.objectId]);
    await retainOpportunityConsumption(c,candidate,'SUCCEEDED',id,actor,request.requestId,signature);await c.query('COMMIT');
    return ClimbingEditorPlaceMutationSchema.parse({place:detail.place,replayed:receipt.replayed,sequence:receipt.sequence});
  }catch(error){await c.query('ROLLBACK').catch(()=>undefined);throw error;}finally{c.release();}
}

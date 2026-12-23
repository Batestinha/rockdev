import {createHash} from 'node:crypto';
import {DiscoveryPlaceReviewRequestSchema,type DiscoveryCandidate} from '@topomare/rockdev-contracts';
import {ClimbingClient,ClimbingTransportError} from '@topomare/rockexplorer/climbing/client';
import {ClimbingEditorPlaceMutationSchema} from '@topomare/rockexplorer/climbing/editor-places';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import {ClimbingRecordSchema,type ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import type {DatabasePool} from '../database.js';

/** The scanner retains evidence; only the owner creates the reviewed cliff.
 * Retrying after a lost acknowledgement reuses the same owner command. */
export async function reviewPotentialCliff(pool:DatabasePool,owner:ClimbingClient,credential:string,actor:string,
  candidate:DiscoveryCandidate,raw:unknown){
  const request=DiscoveryPlaceReviewRequestSchema.parse(raw);
  if(candidate.candidateKind!=='POTENTIAL_CLIFF'||!request.parentId||!['DEVELOPMENT_STARTED','BUSTED'].includes(request.lifecycle))throw new ClimbingTransportError(400,'cliff_sector_and_review_stage_required');
  const hash=(value:unknown)=>createHash('sha256').update(canonicalValue(value)).digest('hex');
  const signature=hash({actor,candidateId:candidate.candidateId,request});
  const h=hash(['rockdev:cliff-candidate',candidate.objectId]),id=`${h.slice(0,8)}-${h.slice(8,12)}-5${h.slice(13,16)}-a${h.slice(17,20)}-${h.slice(20,32)}`;
  const client=await pool.connect();
  try{
    await client.query('BEGIN');
    await client.query("SELECT pg_advisory_xact_lock(hashtextextended($1,0))",['discovery-observation:'+candidate.objectId]);
    const prior=(await client.query('SELECT request_sha256,response_snapshot FROM rockdev.cliff_candidate_reviews WHERE object_id=$1 OR request_id=$2',[candidate.objectId,request.requestId])).rows[0];
    if(prior){if(prior.request_sha256!==signature)throw new ClimbingTransportError(409,'candidate_already_reviewed');
      await owner.editorRecord(credential,id);await client.query('COMMIT');return ClimbingEditorPlaceMutationSchema.parse({...prior.response_snapshot,replayed:true});}
    const intent=(await client.query('SELECT request_sha256,record,evidence FROM rockdev.cliff_candidate_review_intents WHERE object_id=$1 OR request_id=$2',[candidate.objectId,request.requestId])).rows[0];
    let record:ClimbingRecord,evidence:DiscoveryCandidate;
    if(intent){
      if(intent.request_sha256!==signature)throw new ClimbingTransportError(409,'candidate_review_pending');
      record=ClimbingRecordSchema.parse(intent.record);evidence=intent.evidence;
      await owner.editorRecord(credential,record.parentId!);
    }else{
      const current=(await client.query(`SELECT coalesce(revision,0)::int revision,kind FROM rockdev.discovery_effective_candidate_read(ARRAY[$1::uuid])`,[candidate.objectId])).rows[0];
      if(candidate.superseded||!current||current.kind!=='POTENTIAL_CLIFF'||current.revision!==request.expectedObservationRevision)
        throw new ClimbingTransportError(409,'candidate_changed');
      const parent=await owner.editorRecord(credential,request.parentId);
      if(parent.kind!=='SECTOR'||parent.stage==='ARCHIVED')throw new ClimbingTransportError(400,'cliff_sector_required');
      record=ropedCreationRecord(id,'CLIFF',parent.id,request.name);record.stage=request.lifecycle==='POTENTIAL_UNVISITED'?'DEVELOPMENT_STARTED':request.lifecycle;
      record.spatial={point:candidate.location,footprint:null,precision:'APPROXIMATE',horizontalUncertaintyMetres:null,evidenceIds:[]};
      // Imported cliffs (OpenStreetMap natural=cliff) say where they came from; scanner finds say they were detected.
      const origin=candidate.origin?.pipeline;
      record.cliff!.notes=(origin==='OSM_FEATURES'?'Mapped as a cliff in OpenStreetMap.':origin?`Imported from ${origin}.`:'Scanner candidate.')+
        ' Climbing suitability, access and protection are unverified.';evidence=candidate;
      await client.query(`INSERT INTO rockdev.cliff_candidate_review_intents(object_id,candidate_id,request_id,request_sha256,actor_user_id,record,evidence)
        VALUES($1,$2,$3,$4,$5,$6::jsonb,$7::jsonb)`,[candidate.objectId,candidate.candidateId,request.requestId,signature,actor,JSON.stringify(record),JSON.stringify(evidence)]);
    }
    await client.query('COMMIT');
    // No database lock spans the remote write. The immutable intent fixes the
    // exact replay command; the owner rechecks authorization on every call.
    const receipt=await owner.batch(credential,{mutationId:request.requestId,reason:`Review scanner cliff ${candidate.candidateId}`,commands:[{operation:'CREATE',record}]});
    const detail=await owner.editorPlace(credential,id),response=ClimbingEditorPlaceMutationSchema.parse({place:detail.place,replayed:receipt.replayed,sequence:receipt.sequence});
    await client.query('BEGIN');
    await client.query(`INSERT INTO rockdev.cliff_candidate_reviews(object_id,candidate_id,place_id,request_id,request_sha256,actor_user_id,evidence,response_snapshot)
      VALUES($1,$2,$3,$4,$5,$6,$7::jsonb,$8::jsonb) ON CONFLICT(object_id) DO NOTHING`,[candidate.objectId,candidate.candidateId,id,request.requestId,signature,actor,JSON.stringify(evidence),JSON.stringify(response)]);
    await client.query('COMMIT');return response;
  }catch(error){await client.query('ROLLBACK').catch(()=>undefined);throw error;}finally{client.release();}
}

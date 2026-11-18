import {ResolvedRatingsSchema} from '@topomare/rockexplorer/climbing/ratings';
import {apiRequest} from '@topomare/rockdev-web-ui';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {RouteGradeConversionSchema} from '@topomare/rockexplorer/climbing/route-grades';
import {ProtectionStyleSchema} from '@topomare/rockexplorer/climbing/roped-model';
import {shownGrade} from '@topomare/rockexplorer/climbing/explorer';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {loadRopedRecord,saveRopedBatch} from './roped-api.js';
import {ropedEditorBatch} from './roped-editor-batch.js';

/** One retained attempt: a retried click resends the same records and mutation identities, so a lost
 * acknowledgement never creates a second route or pitch, and the photo attachment is replayed, not repeated. */
export type RopedPhotoPending={key:string;recordId:string;name:string;mutationId:string;attachMutationId:string;routeRevision?:number};
type Pending={current:RopedPhotoPending|undefined};

function attempt(pending:Pending,key:string,name:string){
  if(pending.current?.key!==key)pending.current={key,recordId:crypto.randomUUID(),name,mutationId:crypto.randomUUID(),attachMutationId:crypto.randomUUID()};
  return pending.current;
}
export async function attachClimbToPhoto(climbId:string,photoId:string,mutationId:string,expectedRevision:number){
  const response=await apiRequest(`/v1/rockdev/problems/${encodeURIComponent(climbId)}/attach-photo`,{method:'POST',headers:{'content-type':'application/json'},
    body:JSON.stringify({photoId,mutationId,expectedRevision})});
  if(!response.ok){const body=await response.json().catch(()=>({})) as {message?:unknown};
    throw new Error(typeof body.message==='string'?body.message:`Could not attach the climb to this photo (${response.status}).`);}
}

/** A new private route under the cliff, attached to the photo so its line can be drawn at once. */
export async function addRouteOnPhoto({cliffId,photoId,name,pending}:{cliffId:string;photoId:string;name:string;pending:Pending}){
  const p=attempt(pending,`route:${cliffId}:${photoId}`,name);
  const record=ropedCreationRecord(p.recordId,'ROUTE',cliffId,p.name);
  // A cliff added as sport-only or trad-only gives its new routes that protection; any other mix stays to be filled in.
  const kinds:readonly string[]=await loadRopedRecord(cliffId).then((cliff):readonly string[]=>cliff.cliff?.routeKinds??[],():readonly string[]=>[]);
  const style=kinds.includes('sport')!==kinds.includes('trad')?(kinds.includes('sport')?'SPORT' as const:'TRAD' as const):undefined;
  const batch=ropedEditorBatch([{record:style&&record.roped?{...record,roped:{...record.roped,protectionStyle:style}}:record,original:null}],p.mutationId);
  batch.reason='Add a route on a cliff photo';
  const route=(await saveRopedBatch(batch)).records.find(r=>r.id===p.recordId)!;
  await attachClimbToPhoto(route.id,photoId,p.attachMutationId,route.revision);
  pending.current=undefined;return route.id;
}

/** The next pitch of the route in climbing order that has no line on its photos yet, else a new last pitch
 * appended to the route's sequence in the same transaction. Either is then attached to the photo. */
export async function addPitchLineOnPhoto({routeId,photoId,drawn,pitchName,pending}:{routeId:string;photoId:string;drawn:ReadonlySet<string>;
  pitchName:(number:number)=>string;pending:Pending}){
  const route=await loadRopedRecord(routeId);
  if(route.kind!=='ROUTE'||!route.route)throw new Error('Pitch lines are drawn on a route photo');
  const owned=await Promise.all(route.route.pitchIds.filter(id=>!drawn.has(id)).slice(0,4).map(id=>loadRopedRecord(id)));
  const next=owned.find(p=>p.parentId===route.id&&p.stage!=='ARCHIVED');
  const fresh=`pitch:${routeId}:${photoId}:new`;
  if(next&&pending.current?.key!==fresh){
    const p=attempt(pending,`pitch:${routeId}:${photoId}:${next.id}`,next.name);
    await attachClimbToPhoto(next.id,photoId,p.attachMutationId,next.revision);pending.current=undefined;return next.id;
  }
  const p=attempt(pending,fresh,pitchName(route.route.pitchIds.length+1));
  // A retry after a lost acknowledgement finds the pitch already in the sequence: only the attachment remains.
  if(!route.route.pitchIds.includes(p.recordId)){
    const pitch:ClimbingRecord={...ropedCreationRecord(p.recordId,'PITCH',route.id,p.name),visibility:route.visibility,stage:route.stage};
    const structure={...route.route,pitchIds:[...route.route.pitchIds,pitch.id],pitchSequenceComplete:false};
    const batch=ropedEditorBatch([{record:{...route,route:structure},original:route},{record:pitch,original:null}],p.mutationId);
    batch.reason='Add a pitch line on a route photo';
    await saveRopedBatch(batch);
  }
  const saved=await loadRopedRecord(p.recordId);
  await attachClimbToPhoto(saved.id,photoId,p.attachMutationId,saved.revision);
  pending.current=undefined;return saved.id;
}

/** The original grade as printed, with its approximate French equivalent when the scale converts. */
export function ropedTopoGrade(details:Record<string,unknown>):string|undefined{
  const ratings=ResolvedRatingsSchema.safeParse(details.ratings).data;
  if(ratings)return ratings.grade.value?shownGrade(ratings.grade.value):undefined;
  const conversion=RouteGradeConversionSchema.safeParse(details.gradeConversion).data;
  if(conversion){const source=shownGrade(conversion.source);
    return conversion.status==='CONVERTED'&&conversion.french?`${source} (≈ ${conversion.french.value})`:source;}
  const value=typeof details.gradeValue==='string'?details.gradeValue:null,system=typeof details.gradeSystem==='string'?details.gradeSystem:null;
  return value?system?shownGrade({system,value}):value:undefined;
}
export function ropedTopoProtection(details:Record<string,unknown>){
  return ProtectionStyleSchema.safeParse(details.protectionStyle).data;
}

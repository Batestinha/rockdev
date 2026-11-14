import {isRockdevOfflineApproachOperation,RockdevOfflineFieldProblemV13Schema,rockdevProblemComplete,type RockdevOfflineFieldProblemV13,type RockdevOfflineOperationV10,RockdevOfflineFieldProblemV12Schema,type RockdevOfflineFieldProblemV12,type RockdevOfflineOperationV9,type RockdevOfflineOperationReceiptV9} from '@topomare/rockdev-contracts';
import {RockdevPlaceV5Schema,type RockdevPlaceV5} from './current-places.js';
import {currentDevelopmentStage} from '@topomare/rockexplorer/climbing/retired-stage';
import {validateOfflineApproachCapture} from './offline-approach-journal.js';
import type {RockdevOfflineQueueEntry,RockdevOfflineWorkspace} from "./offline-storage.js";

export function offlineOperationPermission(operation:RockdevOfflineOperationV10){
  if(isRockdevOfflineApproachOperation(operation))return "rockdev.curate" as const;
  if(operation.kind==="PHOTO_ADD")return "rockdev.photo.add" as const;
  if(operation.kind==="BOULDER_CREATE"||operation.kind==="BOULDER_POSITION")return "rockdev.boulder.add" as const;
  if(operation.kind==="TOPO_MARKUP"||operation.kind==="PHOTO_REPLACEMENT"||operation.kind==="PHOTO_REPLACEMENT_CONFIRM"||operation.kind==="ARCHIVE_STATE"||operation.kind==="FIELD_PATCH"&&operation.recordKind==="PROBLEM")return "rockdev.topo.draw" as const;
  return "rockdev.location.transition" as const;
}

export function validateOfflineCapture(operation:RockdevOfflineOperationV10,workspace:RockdevOfflineWorkspace,earlier:readonly RockdevOfflineOperationV10[]=[]){
  if(isRockdevOfflineApproachOperation(operation)){
    if(workspace.schemaVersion!==13)throw new Error("Refresh and unlock workspace v13 before editing shared approaches offline");
    return validateOfflineApproachCapture(operation,workspace,earlier.filter(isRockdevOfflineApproachOperation));
  }
  if(operation.kind==="BOULDER_CREATE")return;
  if(operation.kind==="PHOTO_REPLACEMENT_CONFIRM")return;
  if(operation.kind==="PHOTO_REPLACEMENT"){
    if(!("fieldProblems" in workspace))throw new Error("Refresh this photo's field workspace before replacing it offline");
    const drawing=workspace.drawingBases.find(item=>item.photoId===operation.sourcePhotoId);
    if((drawing?.drawingDocumentId??null)!==(operation.sourceDrawing?.drawingDocumentId??null)||
      drawing&&(drawing.archiveState!=="ACTIVE"||drawing.lifecycleRevision!==operation.sourceDrawing?.lifecycleRevision||
        drawing.revisionId!==operation.sourceDrawing?.revisionId))throw new Error("The replacement needs its matching saved source drawing");
    const problems=workspace.fieldProblems.filter(problem=>problem.photoId===operation.sourcePhotoId&&problem.archiveState==="ACTIVE");
    if(problems.length!==operation.sourceProblems.length||problems.some(problem=>!operation.sourceProblems.some(saved=>
      saved.problemId===problem.problemId&&saved.metadataRevision===problem.metadataRevision&&saved.lifecycleRevision===problem.lifecycleRevision)))
      throw new Error("The replacement needs every original active problem and saved revision");
    if(!workspace.placeHierarchy.places.some(place=>place.placeId===operation.boulder.placeId&&place.kind==="BOULDER"))
      throw new Error("Save this Boulder before replacing its photo offline");
    return;
  }
  if(operation.kind==="TOPO_MARKUP"){
    if(operation.photo.referenceKind==="JOURNAL_PHOTO")return;
    const photoId=operation.photo.photoId;
    if(!("fieldProblems" in workspace)||workspace.drawingBases.some(drawing=>drawing.photoId===photoId&&drawing.archiveState==="ARCHIVED"))
      throw new Error("Refresh this photo's workspace before adding markup offline");
    return;
  }
  if(operation.kind==="PHOTO_ADD"){
    if(operation.boulder.referenceKind==="LOCAL_PLACE")return;
    const placeId=operation.boulder.placeId;
    if(!workspace.placeHierarchy.places.some(place=>place.placeId===placeId&&place.kind==="BOULDER"))
      throw new Error("Save this Boulder before attaching photos offline");
    return;
  }
  if(!("fieldRevisions" in workspace))
    throw new Error("Refresh the saved workspace before saving field changes");
  if(operation.kind==="FIELD_PATCH"){
    const saved=workspace.fieldRevisions.find(field=>field.recordKind===operation.recordKind&&
      field.recordId===operation.recordId&&field.fieldKey===operation.fieldKey);
    if(!saved||saved.revision!==operation.expectedFieldRevision)
      throw new Error("This field has no matching saved revision. Refresh the area before editing it.");
    return;
  }
  if(operation.kind==="ARCHIVE_STATE"){
    if(!("fieldProblems" in workspace))throw new Error("Refresh the saved workspace before changing archive state");
    const target=operation.targetKind==="PROBLEM"?
      workspace.fieldProblems.find(problem=>problem.problemId===operation.targetId):
      workspace.drawingBases.find(drawing=>drawing.drawingDocumentId===operation.targetId);
    if(!target||target.lifecycleRevision!==operation.expectedLifecycleRevision)
      throw new Error("This archive state has no matching saved revision. Refresh the area before editing it.");
    return;
  }
  const place=workspace.placeHierarchy.places.find(item=>item.placeId===operation.placeId);
  if(!place||place.aggregateRevision!==operation.expectedAggregateRevision||
    operation.expectedGeometryRevision!==undefined&&place.geometryRevision!==operation.expectedGeometryRevision)
    throw new Error("This place has no matching saved revision. Refresh the area before editing it.");
  if(operation.kind==="BOULDER_POSITION"&&place.kind!=="BOULDER")throw new Error("Only a Boulder can be positioned");
}

/** A recovery uses a fresh operation identity and the exact baseline the user
 * compared. An additional concurrent change requires another comparison. */
export function recoverOfflineStructuralDraft(operation:RockdevOfflineOperationV9,
  receipt:RockdevOfflineOperationReceiptV9,workspace:RockdevOfflineWorkspace){
  if(receipt.status!=="STALE"||receipt.operationId!==operation.operationId)
    throw new Error("This draft has no stale result to compare");
  const changed=()=>new Error("This record changed again. Compare the current value before retrying the saved draft.");
  if(operation.kind==="ARCHIVE_STATE"){
    if(!("fieldProblems" in workspace))throw new Error("Refresh this account's field workspace before recovery");
    const target=operation.targetKind==="PROBLEM"?workspace.fieldProblems.find(problem=>problem.problemId===operation.targetId):
      workspace.drawingBases.find(drawing=>drawing.drawingDocumentId===operation.targetId);
    if(!target||!receipt.lifecycleRevision||target.lifecycleRevision!==receipt.lifecycleRevision)throw changed();
    return {operation:{...operation,expectedLifecycleRevision:target.lifecycleRevision},
      revisionKey:`archive:${operation.targetKind}:${target.lifecycleRevision}`};
  }
  if(operation.kind!=="BOULDER_POSITION"&&operation.kind!=="PLACE_TRANSITION")
    throw new Error("Open this draft online to review its dependencies before recovery");
  if(workspace.schemaVersion<12)throw new Error("Refresh this account's field workspace before recovery");
  const target=workspace.placeHierarchy.places.find(place=>place.placeId===operation.placeId);
  const current=receipt.currentValue as {aggregateRevision?:number;geometryRevision?:number}|undefined;
  const aggregate=receipt.aggregateRevision??current?.aggregateRevision,geometry=receipt.geometryRevision??current?.geometryRevision;
  if(!target||!aggregate||target.aggregateRevision!==aggregate||
    operation.kind==="BOULDER_POSITION"&&(!geometry||target.kind!=="BOULDER"||target.geometryRevision!==geometry))throw changed();
  return operation.kind==="BOULDER_POSITION"?
    {operation:{...operation,expectedAggregateRevision:aggregate,expectedGeometryRevision:geometry!},
      revisionKey:`position:${aggregate}:${geometry}`}:
    {operation:{...operation,expectedAggregateRevision:aggregate,
      lifecycle:currentDevelopmentStage(operation.lifecycle) as typeof operation.lifecycle},revisionKey:`stage:${aggregate}`};
}

/** Apply unapplied device work to map/Browse without changing its saved server baseline. */
export function offlinePlaceDrafts(entries:readonly RockdevOfflineQueueEntry[],accountId:string){
  type PreviewPatch={name?:string;lifecycle?:RockdevPlaceV5['lifecycle'];location?:GeoJSON.Point;positionSource?:string};
  const patches=new Map<string,PreviewPatch>(),ids=new Set<string>();
  const characteristicPatches=new Map<string,Map<string,{value:unknown;observedAt:string}>>();
  const add=(id:string,patch:PreviewPatch)=>{
    ids.add(id);patches.set(id,{...patches.get(id),...patch});
  };
  for(const entry of entries){
    const batch=entry.batch;
    if((batch.schemaVersion===9||batch.schemaVersion===10)&&batch.accountId!==accountId)continue;
    if(batch.schemaVersion!==8&&batch.schemaVersion!==9&&batch.schemaVersion!==10)continue;
    for(const operation of batch.operations){
      const receipt=entry.receipt;
      const status=receipt&&"schemaVersion" in receipt&&(receipt.schemaVersion===9||receipt.schemaVersion===10)&&"operationId" in operation?
        receipt.results.find(result=>result.operationId===operation.operationId)?.status:
        receipt&&"schemaVersion" in receipt&&receipt.schemaVersion===8&&"mutationId" in operation?
          receipt.results.find(result=>result.mutationId===operation.mutationId)?.status:undefined;
      if(status==="APPLIED")continue;
      if(!("kind" in operation)||operation.kind==="FIELD_PATCH"){
        if(operation.recordKind!=="PLACE")continue;
        if(operation.fieldKey==="NAME"&&typeof operation.value==="string")add(operation.recordId,{name:operation.value});
        else if(operation.fieldKey.startsWith("CHARACTERISTIC_")){
          const fields=characteristicPatches.get(operation.recordId)??new Map();
          fields.set(operation.fieldKey.slice("CHARACTERISTIC_".length),{value:operation.value,observedAt:operation.observedAt});
          characteristicPatches.set(operation.recordId,fields);ids.add(operation.recordId);
        }
        else ids.add(operation.recordId);
      }else if(operation.kind==="BOULDER_POSITION")add(operation.placeId,{
        location:operation.location,positionSource:operation.positionSource});
      else if(operation.kind==="PLACE_TRANSITION")add(operation.placeId,{
        lifecycle:currentDevelopmentStage(operation.lifecycle) as typeof operation.lifecycle});
    }
  }
  return {ids,apply:(place:RockdevPlaceV5)=>{
    let characteristics=place.characteristics;
    for(const [key,patch] of characteristicPatches.get(place.placeId)??[]){
      characteristics=characteristics.filter(value=>value.key!==key);
      if(patch.value!==null)characteristics.push({...patch.value as object,resolution:"DIRECT",
        sourceSubject:{kind:"PLACE",subjectId:place.placeId},observedAt:patch.observedAt} as typeof characteristics[number]);
    }
    const preview=RockdevPlaceV5Schema.safeParse({...place,...patches.get(place.placeId),characteristics});
    return preview.success?preview.data:place;
  }};
}

export function offlineProblemDraft(baseline:RockdevOfflineFieldProblemV13,entries:readonly RockdevOfflineQueueEntry[],accountId:string):RockdevOfflineFieldProblemV13;
export function offlineProblemDraft(baseline:RockdevOfflineFieldProblemV12,entries:readonly RockdevOfflineQueueEntry[],accountId:string):RockdevOfflineFieldProblemV12;
export function offlineProblemDraft(baseline:RockdevOfflineFieldProblemV12|RockdevOfflineFieldProblemV13,
  entries:readonly RockdevOfflineQueueEntry[],accountId:string):RockdevOfflineFieldProblemV12|RockdevOfflineFieldProblemV13{
  const parse=(value:RockdevOfflineFieldProblemV12|RockdevOfflineFieldProblemV13)=>'drawingStatus' in value?
    RockdevOfflineFieldProblemV13Schema.parse({...value,complete:rockdevProblemComplete(value.description,value.drawingStatus)}):
    RockdevOfflineFieldProblemV12Schema.parse(value);
  let problem=baseline;
  for(const entry of entries){
    if((entry.batch.schemaVersion!==9&&entry.batch.schemaVersion!==10)||entry.batch.accountId!==accountId)continue;
    for(const operation of entry.batch.operations){
      const receipt=entry.receipt;
      if(receipt&&"schemaVersion" in receipt&&(receipt.schemaVersion===9||receipt.schemaVersion===10)&&
        receipt.results.some(result=>result.operationId===operation.operationId&&result.status==="APPLIED"))continue;
      if(operation.kind==="ARCHIVE_STATE"&&operation.targetKind==="PROBLEM"&&operation.targetId===baseline.problemId)
        problem={...problem,archiveState:operation.archiveState};
      if(operation.kind!=="FIELD_PATCH"||operation.recordKind!=="PROBLEM"||operation.recordId!==baseline.problemId)continue;
      const fields:Record<string,string>={PROBLEM_NAME:"name",GRADE_VALUE:"gradeValue",DESCRIPTION:"description"};
      const field=fields[operation.fieldKey];
      if(field)problem=parse({...problem,[field]:operation.value});
      else if(operation.fieldKey.startsWith("CHARACTERISTIC_")){
        const key=operation.fieldKey.slice("CHARACTERISTIC_".length);
        const characteristics=problem.characteristics.filter(value=>value.key!==key);
        if(operation.value!==null)characteristics.push({...operation.value as object,
          resolution:"DIRECT",sourceSubject:{kind:"PROBLEM",subjectId:problem.problemId},
          observedAt:operation.observedAt} as typeof characteristics[number]);
        problem=parse({...problem,characteristics});
      }
    }
  }
  return problem;
}

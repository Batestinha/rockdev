import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {VerificationSchema} from '@topomare/rockexplorer/climbing/unverified';
import type {ProblemReference,TopoProblemDetails} from '@topomare/rockexplorer';
import {TopoCard,MediaGroups,ClimbLinePending,climbPendingLines,pendingLinesForPhoto} from '@topomare/rockexplorer';
import {groupProblemVariants} from '@topomare/rockexplorer/climbing/problem-variants';
import {ExistingProblemPicker} from './ExistingProblemPicker.js';
import type {ClimbingExplorerItem} from '@topomare/rockexplorer/climbing/explorer';
import {ropedGradeVerification} from './roped-grade-verification.js';
import {loadRopedChildren} from './roped-api.js';
import {addPitchLineOnPhoto,addRouteOnPhoto,ropedTopoGrade,ropedTopoProtection,type RopedPhotoPending} from './roped-topo-actions.js';
import {PhotoOrderEditor} from './PhotoOrderEditor.js';
import {WorkflowHeading} from './WorkflowSurface.js';
import type {
  CharacteristicReadValue,
  RockdevPlaceMediaResponseV5,
  RockdevProblemRecordV3,
  RockdevPhotoReplacementDraft,
  RockdevPhotoRecord,
} from "@topomare/rockdev-contracts";
import {
  Alert, Avatar, Button, Card, Collapse, Empty, Form, Image, Input, Modal, Skeleton, Space, Tag, Typography,
} from "antd";
import { Archive, ImagePlus, Mountain, PenLine, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import {TopoPreview} from "./TopoPreview.js";
import {useDrawpileWorkflow} from './DrawpileWorkflowContext.js';
import { BoulderPhotoUploads } from "./BoulderPhotoUploads.js";
import {BoulderUndrawnProblems} from "./BoulderUndrawnProblems.js";
import {PhotoSourcePicker} from './PhotoSourcePicker.js';
import { useUploadedPhotoRevision } from "./PhotoUploads.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {SavedProblemDetails} from "./SavedProblemDetails.js";
import {OfflinePhotoReplacementCapture} from "./OfflinePhotoReplacement.js";
import {OfflinePhotoMarkup} from "./OfflinePhotoMarkup.js";
import {IncrementalSha256} from "./sha256-incremental.js";
import {useLanguage} from "./language.js";
import {
  archiveProblem, beginPhotoReplacement,
  cancelPhotoReplacement, completePhotoUpload, confirmPhotoReplacement, createProblem,
  createProblemOnPhoto, createReplacementPhotoUpload, deletePhoto,
  loadPlaceMediaV5, createProblemDraft, photoDeclaration, preparePhotoReplacement, putPhotoUpload,
  readPhotoReplacement, restoreProblem, updateProblem,
} from "./media-api.js";
import {CollaborativeProblemEditor} from "./CollaborativeProblemEditor.js";
import {ImportedClimbDetails} from './ImportedClimbDetails.js';
import {CatalogSourceDetails} from './CatalogSourceDetails.js';
import {collaborationActivityLabel,currentCollaborators,subscribePlaceCollaboration} from "./place-collaboration-stream.js";
import {loadActorLabels} from "./actor-labels-api.js";
import {
  CharacteristicTags, TopoProblemFields, problemCharacteristicFields, problemCharacteristicMutations, type LineFields,
} from "./TopoProblemDetails.js";

interface DeleteFields { reason: string }
interface ArchiveFields { reason: string }
type Drawing = NonNullable<RockdevPlaceMediaResponseV5["boulders"][number]["photos"][number]["drawing"]>;

function SavedPhoto({photo,boulderName,boulderId}:{photo:RockdevPhotoRecord;boulderName:string;boulderId:string}){
  const {t,dateLocale,tm}=useLanguage();
  const offline=useRockdevOffline();
  const [url,setUrl]=useState<string>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
  useEffect(()=>()=>{if(url)URL.revokeObjectURL(url);},[url]);
  const open=async()=>{
    setBusy(true);setError(undefined);
    try{
      const bytes=await offline.protectedObject(photo.id);
      if(!bytes)throw new Error(t("This photo has not finished saving on this device"));
      if(new IncrementalSha256().update(bytes).digestHex()!==photo.blobSha256)
        throw new Error(t("This saved photo failed its integrity check. Save the original again when connected."));
      setUrl(URL.createObjectURL(new Blob([Uint8Array.from(bytes)],{type:photo.mimeType})));
    }catch(caught){setError(caught instanceof Error?caught.message:t("Saved photo is unavailable"));}
    finally{setBusy(false);}
  };
  return <Card size="small" aria-label={t("Saved photo for {name}",{name:boulderName})}>
    <Space direction="vertical" className="site-detail-stack">
      <Typography.Text>{t("{value1} · {value2} × {value3} px", {value1: new Date(photo.capturedAt).toLocaleDateString(dateLocale), value2: photo.width, value3: photo.height})}</Typography.Text>
      {url?<Image src={url} alt={t("Saved photo for {name}",{name:boulderName})} className="boulder-photo rockdev-saved-photo"/>:
        <Button loading={busy} onClick={()=>void open()}>{t("Open saved photo")}</Button>}
      {error?<Alert type="warning" message={tm(error)}/>:null}
      {url?<OfflinePhotoMarkup image={{sha256:photo.blobSha256,width:photo.width,height:photo.height}}
        reference={{referenceKind:"PHOTO",photoId:photo.id}} url={url}/>:null}
      <OfflinePhotoReplacementCapture photoId={photo.id} boulderId={boulderId}/>
      {(offline.snapshot&&'fieldProblems' in offline.snapshot.workspace)?offline.snapshot.workspace.fieldProblems.filter(problem=>problem.photoId===photo.id)
        .map(problem=><SavedProblemDetails key={problem.problemId} problem={problem}/>):null}
    </Space>
  </Card>;
}

function problemDetails({problem,variant=false,references,onReference,busy,onEdit,onResume,onArchive,onRestore,t,roped}:{
  problem:RockdevProblemRecordV3;variant?:boolean;references:readonly ProblemReference[];onReference:(id:string)=>void;busy:boolean;
  onEdit:()=>void;onResume:()=>void;onArchive:()=>void;onRestore:()=>void;t:ReturnType<typeof useLanguage>['t'];
  /** A route or pitch line: its owner record's original grade, French conversion and protection, never a Font grade. */
  roped?:{item:ClimbingExplorerItem|undefined;kind:'ROUTE'|'PITCH';onEdit:(()=>void)|undefined}|undefined;
}):TopoProblemDetails{
  const ropedProtection=roped?.item?ropedTopoProtection(roped.item.details):undefined;
  return {id:problem.id,name:problem.presentationName,number:problem.archiveState==='ACTIVE'?problem.number:undefined,
    label:problem.archiveState==='ACTIVE'?problem.label:undefined,
    grade:roped?.item?ropedTopoGrade(roped.item.details):problem.gradeValue??undefined,description:problem.description,
    ...(ropedProtection?{protectionStyle:ropedProtection}:{}),
    verification:(roped?.item?.view?roped.item.view.record.verification:VerificationSchema.safeParse(roped?.item?.details.verification).data),

    references,onReference,characteristics:problem.characteristics,
    badges:<>{variant?<Tag>{t('Variant')}</Tag>:null}{problem.archiveState==='ARCHIVED'?<Tag>{t('Archived')}</Tag>:null}
      {problem.archiveState==='ACTIVE'&&!problem.complete?<Tag color="warning">{t('Draft')}</Tag>:null}
      {problem.catalogState==='ATTENTION_REQUIRED'?<Tag color="warning">{t('Sync needs curator attention')}</Tag>:null}</>,
    notice:problem.editorLease.state==='HELD'?<Typography.Text type="secondary">{t('{name} is editing this problem.',{name:problem.editorLease.editorDisplayName??t('Another person')})}</Typography.Text>:null,
    menuActions:[
      ...(problem.archiveState==='ACTIVE'&&!problem.complete&&problem.capabilities.canEditProblem?[{key:'resume',label:t('Resume drawing'),icon:<PenLine size={15}/>,disabled:busy,onSelect:onResume}]:[]),
      ...(problem.archiveState==='ACTIVE'&&problem.capabilities.canEditProblem&&!roped?[{key:'edit',label:t('Edit problem'),icon:<PenLine size={15}/>,disabled:busy,onSelect:onEdit}]:[]),
      ...(problem.archiveState==='ACTIVE'&&roped?.onEdit?[{key:'edit',label:t(roped.kind==='PITCH'?'Edit pitch':'Edit route'),icon:<PenLine size={15}/>,disabled:busy,onSelect:roped.onEdit}]:[]),
      ...(problem.archiveState==='ACTIVE'&&problem.capabilities.canArchiveProblem?[{key:'archive',label:t('Archive problem'),icon:<Archive size={15}/>,disabled:busy,danger:true,onSelect:onArchive}]:[]),
      ...(problem.archiveState==='ARCHIVED'&&problem.capabilities.canRestoreProblem?[{key:'restore',label:t('Restore problem'),icon:<RotateCcw size={15}/>,disabled:busy,onSelect:onRestore}]:[]),
    ]};
}

export function RockdevMediaPanel({
  placeId, refreshVersion = 0, compact = false, includeArchived = false,active=true,roped=false,placeKind,onEditClimb,ownerRecord,
}: {
  placeId: string; compact?: boolean; refreshVersion?: number; drawpileClientOrigin?: string;active?:boolean;
  drawpileConfigurationError?: string; includeArchived?: boolean;roped?:boolean;
  /** The selected place's kind. A cliff's photos take routes, a route's photos take its pitches. */
  placeKind?:string;ownerRecord?:ClimbingRecord|undefined;onEditClimb?:(id:string)=>void;
}) {
  const {t,tm}=useLanguage();
  const [media, setMedia] = useState<RockdevPlaceMediaResponseV5>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [editorError, setEditorError] = useState<string>();
  const [reloadVersion, setReloadVersion] = useState(0);
  const [collaborators,setCollaborators]=useState<{actor_user_id:string;field_key:string}[]>([]);
  const [collaboratorLabels,setCollaboratorLabels]=useState<Map<string,string>>(new Map());
  const [recentActivity,setRecentActivity]=useState<string[]>([]);
  const [problemTarget, setProblemTarget] = useState<{ drawing?: Drawing; photoId: string; problem?: RockdevProblemRecordV3 }>();
  const [deleteTarget, setDeleteTarget] = useState<string>();
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; restore: boolean;revision:number }>();
  const [replacementTarget, setReplacementTarget] = useState<{ photoId: string; draft?: RockdevPhotoReplacementDraft }>();
  const [replacementUploading, setReplacementUploading] = useState(false);
  const [lineForm] = Form.useForm<LineFields>();
  const [deleteForm] = Form.useForm<DeleteFields>();
  const [archiveForm] = Form.useForm<ArchiveFields>();
  const pendingProblemSave = useRef<{ key: string; mutationId: string; observedAt: string } | undefined>(undefined);
  const mediaScope = useRef({ placeId, includeArchived });
  const offline = useRockdevOffline();
  const uploadedRevision = useUploadedPhotoRevision();
  const reload = useCallback(() => setReloadVersion((value) => value + 1), []);
  const workflowEditor=useDrawpileWorkflow(active&&offline.online,reloadVersion,reload);
  // Which media groups are cliffs or routes, and their routes or pitches as the owner presents them.
  const [childKinds,setChildKinds]=useState<ReadonlyMap<string,string>>();
  const [ropedItems,setRopedItems]=useState<ReadonlyMap<string,ClimbingExplorerItem>>(new Map());
  const pendingRoped=useRef<RopedPhotoPending|undefined>(undefined);
  const groupKind=useCallback((id:string)=>media?.scopeKind==='BOULDER'?placeKind??(roped?'CLIFF':'BOULDER'):childKinds?.get(id)??'BOULDER',[media?.scopeKind,placeKind,roped,childKinds]);
  const kindsReady=media?.scopeKind==='BOULDER'||childKinds!==undefined;
  const ropedGroupKey=media?media.boulders.filter(b=>b.photos.length).map(b=>b.id).join(','):'';
  useEffect(()=>{
    if(!offline.online||!media){return;}
    const controller=new AbortController();
    if(media.scopeKind==='SECTOR')void loadRopedChildren(placeId,controller.signal).then(page=>{
      if(!controller.signal.aborted)setChildKinds(new Map(page.items.map(item=>[item.id,item.kind])));})
      .catch(()=>{if(!controller.signal.aborted)setChildKinds(new Map());});
    else setChildKinds(undefined);
    return()=>controller.abort();
  },[offline.online,placeId,media?.scopeKind,reloadVersion]);
  useEffect(()=>{
    const ids=ropedGroupKey?ropedGroupKey.split(',').slice(0,50):[];
    if(!offline.online||!ids.length){setRopedItems(new Map());return;}
    const controller=new AbortController();
    void (async()=>{const items=new Map<string,ClimbingExplorerItem>();
      for(let i=0;i<ids.length;i+=4)for(const page of await Promise.all(ids.slice(i,i+4).map(id=>loadRopedChildren(id,controller.signal))))
        for(const item of page.items)items.set(item.id,item);
      if(!controller.signal.aborted)setRopedItems(items);})().catch(()=>undefined);
    return()=>controller.abort();
  },[offline.online,ropedGroupKey,reloadVersion]);

  useEffect(()=>{
    if(!media)return;
    setProblemTarget(current=>{
      if(!current?.problem)return current;
      const latest=media.boulders.flatMap(boulder=>boulder.photos)
        .flatMap(photo=>photo.drawing?.problems??[])
        .find(problem=>problem.id===current.problem?.id);
      return latest&&JSON.stringify(latest)!==JSON.stringify(current.problem)
        ?{...current,problem:latest}:current;
    });
  },[media]);

  useEffect(() => {
    const scopeChanged = mediaScope.current.placeId !== placeId || mediaScope.current.includeArchived !== includeArchived;
    if (scopeChanged) {
      mediaScope.current = { placeId, includeArchived };
      setMedia(undefined);
      setEditorError(undefined);
    }
    if (!offline.online) {
      setMedia(undefined); setLoading(false);
      setError("Reconnect to load the upgraded field workspace. Saved offline work remains in its encrypted queue.");
      return;
    }
    const controller = new AbortController();
    let pollTimer: number | undefined;
    setLoading(scopeChanged || media === undefined);
    if (scopeChanged || media === undefined) setError(undefined);
    void loadPlaceMediaV5(placeId, controller.signal, {
      boulderCharacteristicFilters: [], problemCharacteristicFilters: [], includeArchived,
    }).then((result) => {
      if (!controller.signal.aborted) {
        setMedia((current) => JSON.stringify(current) === JSON.stringify(result) ? current : result);
        setError(undefined);
        const pending = result.boulders.some((boulder) => boulder.photos.some((photo) =>
          photo.drawing?.state === "PENDING_PROVISION" || photo.drawing?.previewUpdating));
        if (pending) {
          const editorOpen = result.boulders.some((boulder) => boulder.photos.some((photo) =>
            photo.drawing?.problems.some((problem) => problem.editorLease.state === "HELD")));
          pollTimer = window.setTimeout(reload, editorOpen ? 10_000 : 2_000);
        }
      }
    })
      .catch((caught) => { if (!controller.signal.aborted) setError(caught instanceof Error ? caught.message : "Could not load photos and topos"); })
      .finally(() => { if (!controller.signal.aborted) setLoading(false); });
    return () => { controller.abort(); if (pollTimer !== undefined) window.clearTimeout(pollTimer); };
  }, [includeArchived, offline.online, placeId, refreshVersion, reload, reloadVersion, uploadedRevision]);

  const openProblem = (photoId: string, drawing?: Drawing, problem?: RockdevProblemRecordV3) => {
    setError(undefined); setProblemTarget({ photoId, ...(drawing ? { drawing } : {}), ...(problem ? { problem } : {}) });
    pendingProblemSave.current = undefined;
    lineForm.setFieldsValue(problem ? {
      problemName: problem.problemName ?? "", gradeValue: problem.gradeValue,
      description: problem.description, landing: undefined, highball: false,
      highballHeightMetres: undefined, tideDependent: false,
      tideMaximumHeightMetres: undefined, tideReferenceStation: undefined,
      ...problemCharacteristicFields(problem.characteristics),
    } : { problemName: "", gradeValue: undefined, description: "", landing: undefined,
      highball: false, highballHeightMetres: undefined, tideDependent: false,
      tideMaximumHeightMetres: undefined, tideReferenceStation: undefined });
  };

  const launchEditor = async (problemId: string,photoId?:string) => {
    setEditorError(undefined);
    try {
      const sourcePhoto=photoId??media?.boulders.flatMap(b=>b.photos).find(p=>p.drawing?.problems.some(problem=>problem.id===problemId))?.id;
      if(!sourcePhoto)throw Error('Refresh this photo before opening its problem draft.');
      await workflowEditor.switchTo(problemId,sourcePhoto);
    } catch (caught) {
      setEditorError(caught instanceof Error ? caught.message : "Could not open topo editor");
    }
  };

  /** Add problem creates a lightweight draft and goes straight to drawing; details are filled in beside the canvas. */
  const pendingAdd=useRef<{photoId:string;mutationId:string;observedAt:string}|undefined>(undefined);
  const addProblem=async(photoId:string,drawing?:Drawing)=>{
    if(busy)return;setBusy(true);setError(undefined);
    try{
      if(pendingAdd.current?.photoId!==photoId)pendingAdd.current={photoId,mutationId:crypto.randomUUID(),observedAt:new Date().toISOString()};
      const {mutationId,observedAt}=pendingAdd.current;
      const result=await createProblemDraft(drawing?{drawingDocumentId:drawing.id}:{photoId},{mutationId,problemName:null,description:'',observedAt,characteristics:[]});
      pendingAdd.current=undefined;reload();await launchEditor(result.problemId,photoId);
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not add the problem");}
    finally{setBusy(false);}
  };
  /** Add route: a new private route under this cliff, drawn at once on the photo, like Add problem.
   * Add pitch line: the route's next undrawn pitch, or a new last pitch, drawn on the route's photo. */
  const addRopedLine=async(kind:'ROUTE'|'PITCH',groupId:string,photoId:string)=>{
    if(busy)return;setBusy(true);setError(undefined);
    try{
      const group=media?.boulders.find(b=>b.id===groupId);
      const drawn=new Set(group?.photos.flatMap(photo=>photo.drawing?.problems.filter(p=>p.archiveState==='ACTIVE').map(p=>p.id)??[])??[]);
      const id=kind==='ROUTE'?await addRouteOnPhoto({cliffId:groupId,photoId,pending:pendingRoped,
        name:t('Route {number}',{number:[...ropedItems.values()].filter(i=>i.parentId===groupId&&i.kind==='ROUTE').length+1})}):
        await addPitchLineOnPhoto({routeId:groupId,photoId,pending:pendingRoped,drawn,pitchName:number=>t('Pitch {number}',{number})});
      reload();await launchEditor(id,photoId);
    }catch(caught){setError(caught instanceof Error?caught.message:kind==='ROUTE'?'Could not add the route':'Could not add the pitch line');}
    finally{setBusy(false);}
  };
  const editorPhoto=workflowEditor.target?media?.boulders.flatMap(boulder=>boulder.photos).find(photo=>photo.id===workflowEditor.target!.photoId):undefined;
  const editorProblems=editorPhoto?.drawing?.problems.filter(problem=>problem.archiveState==='ACTIVE')
    .map(problem=>{const number=workflowEditor.target?.numbers?.[problem.id]??problem.number;return {...problem,...(number?{number,presentationName:problem.problemName?.trim()||t('Problem {number}',{number})}:{})};})
    .toSorted((a,b)=>(a.number??Infinity)-(b.number??Infinity)||a.stableCode.localeCompare(b.stableCode,undefined,{numeric:true}))??[];
  const referencesForPhoto=(photoId:string|undefined):ProblemReference[]=>{
    const boulder=media?.boulders.find(b=>b.photos.some(photo=>photo.id===photoId));
    return boulder?.photos.flatMap((photo,photoIndex)=>photo.drawing?.problems.filter(problem=>problem.archiveState==='ACTIVE').map(problem=>{
      const live=editorProblems.find(p=>p.id===problem.id),number=live?.number??problem.number;
      return {id:problem.id,name:live?.presentationName??problem.presentationName,number,photoLabel:boulder.photos.length>1?t('Photo {number}',{number:photoIndex+1}):undefined};
    })??[])??[];
  };
  const openReference=(id:string)=>{for(const boulder of media?.boulders??[])for(const photo of boulder.photos){const problem=photo.drawing?.problems.find(p=>p.id===id);if(problem){openProblem(photo.id,photo.drawing,problem);return;}}};
  const editorProblem=editorProblems.find(problem=>problem.id===workflowEditor.target?.problemId);
  const editorGroup=editorPhoto?media?.boulders.find(b=>b.photos.some(photo=>photo.id===editorPhoto.id)):undefined;
  const editorGroupKind=editorGroup?groupKind(editorGroup.id):undefined;
  useEffect(()=>{
    if(!offline.online)return;
    return subscribePlaceCollaboration(placeId,{
      onSnapshot:snapshot=>{setCollaborators(currentCollaborators(snapshot));
        setRecentActivity(snapshot.activity.map(collaborationActivityLabel));},
      onChange:change=>{
      if(change.event_kind==="COMMIT"||change.event_kind==="STRUCTURAL"||
        change.event_kind==="TOPO_STATUS"){
        setRecentActivity(current=>[collaborationActivityLabel(change),...current].slice(0,10));
        reload();
      }
      },
      onRefresh:reload,
    });
  },[offline.online,placeId,reload]);
  useEffect(()=>{
    const ids=[...new Set(collaborators.map(item=>item.actor_user_id))];
    if(!ids.length){setCollaboratorLabels(new Map());return;}
    const controller=new AbortController();
    void loadActorLabels(ids,controller.signal).then(labels=>{
      if(!controller.signal.aborted)setCollaboratorLabels(labels);
    }).catch(()=>undefined);
    return()=>controller.abort();
  },[collaborators]);

  const saveProblem = async (editLine: boolean) => {
    if (!problemTarget || busy) return;
    let values: LineFields;
    try { values = await lineForm.validateFields(); } catch { return; }
    setBusy(true); setError(undefined);
    try {
      const problemName = values.problemName?.trim() || null;
      const gradeValue = values.gradeValue?.trim() || undefined;
      const saveKey = JSON.stringify({ photoId: problemTarget.photoId,
        problemId: problemTarget.problem?.id, values });
      if (pendingProblemSave.current?.key !== saveKey) {
        pendingProblemSave.current = { key: saveKey, mutationId: crypto.randomUUID(),
          observedAt: new Date().toISOString() };
      }
      const { mutationId, observedAt } = pendingProblemSave.current;
      const result=await createProblemDraft(problemTarget.drawing?{drawingDocumentId:problemTarget.drawing.id}:{photoId:problemTarget.photoId},{
        mutationId,problemName,...(gradeValue?{gradeSystem:'Font' as const,gradeValue}:{}),
        description:values.description,observedAt,characteristics:problemCharacteristicMutations(values),
      });
      pendingProblemSave.current = undefined;
      setProblemTarget(undefined); lineForm.resetFields(); reload();
      if (editLine) await launchEditor(result.problemId,problemTarget.photoId);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not save the problem");
    } finally { setBusy(false); }
  };

  const mutateLifecycle = async () => {
    if (!archiveTarget) return;
    const values = await archiveForm.validateFields();
    setBusy(true); setError(undefined);
    try {
      await (archiveTarget.restore ? restoreProblem : archiveProblem)(archiveTarget.id, values.reason,archiveTarget.revision);
      setArchiveTarget(undefined); archiveForm.resetFields(); reload();
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not change archive state"); }
    finally { setBusy(false); }
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    const values = await deleteForm.validateFields(); setBusy(true); setError(undefined);
    try { await deletePhoto(deleteTarget, values.reason); setDeleteTarget(undefined); deleteForm.resetFields(); reload(); }
    catch (caught) { setError(caught instanceof Error ? caught.message : "Could not delete photo"); }
    finally { setBusy(false); }
  };

  const startReplacement = async () => {
    if (!replacementTarget || busy) return;
    setBusy(true); setError(undefined);
    try {
      const started = await beginPhotoReplacement(replacementTarget.photoId, crypto.randomUUID());
      const draft = await readPhotoReplacement(started.replacementId);
      setReplacementTarget({ photoId: replacementTarget.photoId, draft });
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not start photo replacement"); }
    finally { setBusy(false); }
  };

  const uploadReplacement = async (file: File | undefined) => {
    const draft = replacementTarget?.draft;
    if (!draft || !file || replacementUploading) return;
    setReplacementUploading(true); setError(undefined);
    try {
      if (!["image/jpeg", "image/png", "image/webp"].includes(file.type) || file.size < 1 || file.size > 67_108_864)
        throw new Error("Choose a JPEG, PNG, or WebP photo up to 64 MiB.");
      const details = await photoDeclaration(file);
      const declaration = { mutationId: crypto.randomUUID(), fileName: file.name,
        mimeType: file.type as "image/jpeg" | "image/png" | "image/webp", byteSize: file.size,
        capturedAt: new Date(file.lastModified).toISOString(), ...details };
      const intent = await createReplacementPhotoUpload(draft.replacementId, declaration);
      await putPhotoUpload(intent, file);
      const completed = await completePhotoUpload(intent.uploadId);
      if (completed.blobSha256 !== declaration.sha256) throw new Error("Protected photo verification returned different bytes.");
      setReplacementTarget({ photoId: replacementTarget!.photoId,
        draft: await readPhotoReplacement(draft.replacementId) });
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not upload replacement photo"); }
    finally { setReplacementUploading(false); }
  };

  const changeReplacement = async (action: "prepare" | "refresh" | "confirm" | "cancel") => {
    const target = replacementTarget, draft = target?.draft;
    if (!target || !draft || busy) return;
    setBusy(true); setError(undefined);
    try {
      const next = action === "prepare" ? await preparePhotoReplacement(draft.replacementId)
        : action === "confirm" ? await confirmPhotoReplacement(draft.replacementId)
        : action === "cancel" ? await cancelPhotoReplacement(draft.replacementId)
        : await readPhotoReplacement(draft.replacementId);
      if (next.state === "COMPLETED" || next.state === "CANCELLED") {
        setReplacementTarget(undefined); reload();
      } else setReplacementTarget({ photoId: target.photoId, draft: next });
    } catch (caught) { setError(caught instanceof Error ? caught.message : "Could not update photo replacement"); }
    finally { setBusy(false); }
  };

  const archivedCount = useMemo(() => media?.boulders.reduce((sum, boulder) => sum + boulder.archivedTopoCount, 0) ?? 0, [media]);
  if (loading && !media) return <Skeleton active />;

  if(!offline.online){
    const workspace=offline.snapshot?.workspace;
    const byId=new Map(workspace?.placeHierarchy.places.map(place=>[place.placeId,place])??[]);
    const belongs=(id:string)=>{
      let current=byId.get(id);const visited=new Set<string>();
      while(current&&!visited.has(current.placeId)){
        if(current.placeId===placeId)return true;
        visited.add(current.placeId);current=current.parentPlaceId?byId.get(current.parentPlaceId):undefined;
      }
      return false;
    };
    const savedBoulders=new Map(Object.values(offline.snapshot?.mediaByPlace??{})
      .flatMap(saved=>saved.boulders).filter(boulder=>belongs(boulder.id)).map(boulder=>[boulder.id,boulder] as const));
    const boulders=(workspace?.placeHierarchy.places??[]).filter(place=>place.kind==="BOULDER"&&belongs(place.placeId))
      .map(place=>({id:place.placeId,name:place.name,photos:savedBoulders.get(place.placeId)?.photos??[]}));
    return <Space direction="vertical" size="middle" className="site-detail-stack">
      {!compact?<Typography.Title level={4}>{t("Saved photos")}</Typography.Title>:null}
      {boulders.length===0?<Empty description={t("No protected photos were saved for this place. Connect and save photos for its map area.")}/>:
        boulders.map(boulder=><Card key={boulder.id} size="small" title={`${boulder.name} · ${t("{count} photos",{count:boulder.photos.length})}`}>
          <BoulderPhotoUploads boulderId={boulder.id} canAdd={false} available={true} photos={boulder.photos}/>
          {boulder.photos.length?boulder.photos.map(photo=><SavedPhoto key={photo.id} photo={photo} boulderName={boulder.name} boulderId={boulder.id}/>):
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("No photos for this boulder")}/>}
        </Card>)}
      <Typography.Text type="secondary">{t("Saved originals and problem details are available offline.")}</Typography.Text>
    </Space>;
  }

  const ownStatus=climbPendingLines(ownerRecord?.climb);
  const pendingForPhoto=(photo:RockdevPlaceMediaResponseV5['boulders'][number]['photos'][number])=>{
    const candidates=[...photo.drawing?.problems.flatMap(problem=>{
      const item=ropedItems.get(problem.climb?.id??problem.id);
      return item?[{details:item.view?.record.climb??item.details.climb,media:item.view?.media??item.media}]:[];
    })??[],{details:ownerRecord?.climb,media:ownerRecord?.media??[]}];
    return [...new Set(candidates.flatMap(candidate=>{
      const photoRef=candidate.media.find(ref=>ref.id===photo.id||ref.assetId===photo.id);
      const original=photoRef?.preparation?.originalSha256??photoRef?.publication?.originalSha256??photoRef?.imageView?.originalSha256??photoRef?.sha256??undefined;
      return pendingLinesForPhoto(climbPendingLines(candidate.details),original).map(line=>line.reason);
    }))];
  };
  return <Space direction="vertical" size="middle" className="site-detail-stack">
    {[...new Set(ownStatus.map(line=>line.reason))].map(reason=><ClimbLinePending key={reason} reason={reason} expanded/>)}
    {!compact ? <WorkflowHeading title={t("Photos & Topos")} description={t("Upload photographs, author topos and develop problems.")}/> : null}
    {error ? <Alert type="error" showIcon message={t("Photo and topo request failed")} description={tm(error)}
      action={<Button onClick={reload} disabled={!offline.online} loading={loading}>{t("Retry")}</Button>} /> : null}
    {editorError ? <Alert type="error" showIcon message={t("Problem editor could not open")} description={editorError}
      closable onClose={() => setEditorError(undefined)} /> : null}
    {archivedCount > 0 && !includeArchived ? <Button icon={<Archive size={16} />} onClick={() => {
      const url = new URL(window.location.href); url.searchParams.set("view", "browse");
      url.searchParams.set("archive", "ARCHIVED"); url.searchParams.set("boulder", media!.boulders.find((boulder) => boulder.archivedTopoCount > 0)!.id);
      window.history.pushState({}, "", url); window.dispatchEvent(new PopStateEvent("popstate"));
    }}>{t("Browse archived problems")}</Button> : null}
    {!media ? null : media.boulders.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("No boulders have been accepted for this location.")} /> :
      <MediaGroups expanded={compact || media.scopeKind === "BOULDER"}
        groups={media.boulders.map((boulder) => ({ id: boulder.id,name:boulder.name,count:boulder.photos.length,
          content: <Space direction="vertical" size="middle" className="site-detail-stack">
            {boulder.notes ? <Typography.Paragraph>{boulder.notes}</Typography.Paragraph> : null}
            {boulder.characteristics.length ? <CharacteristicTags values={boulder.characteristics as CharacteristicReadValue[]} /> : null}
            <BoulderUndrawnProblems boulderId={boulder.id} refresh={media}/>
            <BoulderPhotoUploads boulderId={boulder.id} canAdd={media.capabilities.canAddPhoto}
              available={media.acceptsNewBoulderMedia} photos={[]} />
            {media.capabilities.canDrawTopo&&boulder.photos.length>1?<PhotoOrderEditor boulderId={boulder.id} disabled={busy} onChanged={reload}/>:null}
            {boulder.photos.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description={t("No photos yet.")} /> :
              boulder.photos.map((photo) => {
              const pending=pendingForPhoto(photo);
              const withholdPreview=pending.length>0&&(photo.previewKind==='COMPOSITE'||photo.provisional===true);
              return <TopoCard key={photo.id} preview={<>
                  {!withholdPreview&&photo.provisional?<Alert type="info" showIcon message={t("Original guide topo")}
                    description={t("Shown as printed until its cleaned photo is ready. Its lines can be edited then.")}/>:null}
                  <TopoPreview photoId={photo.id} pendingReasons={pending} withholdPreview={withholdPreview} alt={t("Topo preview for {name}",{name:boulder.name})}
                    {...(photo.currentPreviewRevisionId ? { revisionId: photo.currentPreviewRevisionId } : {})}
                    problems={groupProblemVariants((photo.drawing?.problems.toSorted((a,b)=>(a.number??Infinity)-(b.number??Infinity)||a.stableCode.localeCompare(b.stableCode,undefined,{numeric:true}))??[])
                      .map(problem=>({...problem,variantOfId:problem.variantOfId??null}))).flatMap(({problem,variant})=>[problemDetails({
                      problem,variant,references:referencesForPhoto(photo.id),onReference:openReference,busy,t,
                      roped:problem.climb&&problem.climb.kind!=='PROBLEM'?{item:ropedItems.get(problem.climb.id),kind:problem.climb.kind,
                        onEdit:onEditClimb?()=>onEditClimb(problem.climb?.id??problem.id):undefined}:undefined,
                      onEdit:()=>openProblem(photo.id,photo.drawing!,problem),onResume:()=>void launchEditor(problem.id,photo.id),
                      onArchive:()=>setArchiveTarget({id:problem.id,restore:false,revision:problem.metadataRevision}),onRestore:()=>setArchiveTarget({id:problem.id,restore:true,revision:problem.metadataRevision}),
                    }),
                      // A variant sharing this line (a sit or stand start) with no drawing of its own, from its owner record.
                      ...(photo.drawing?.undrawnVariants??[]).filter(other=>other.variantOfId===problem.id).map(other=>({id:other.id,name:other.name,
                        ...(other.grade?{grade:other.grade}:{}),badges:<><Tag>{t('Variant')}</Tag><Tag>{t('No line of its own')}</Tag></>}))])}
                    updating={photo.drawing?.previewUpdating ?? false}
                    lineMissing={!pending.length&&!!photo.hasTopo && !!photo.drawing?.problems.length &&
                      photo.drawing.problems.every((problem) => problem.drawingStatus.state === "VERIFIED_EMPTY")}
                    actions={<>
                  {photo.canAddProblem && kindsReady && groupKind(boulder.id)!=='ROUTE' ?
                    <Button type="primary" icon={<Plus size={16} />} aria-label={t("Add problem")} title={t("Add problem")} disabled={busy || photo.drawing?.state === "PENDING_PROVISION"}
                      onClick={() => void addProblem(photo.id, photo.drawing)}/> : null}
                  {/* Routes belong on cliffs: the owner refuses a route or pitch on a boulder (409, owner 2.6.4 persistGraph). */}
                  {photo.canAddProblem && kindsReady && !['ROUTE','BOULDER'].includes(groupKind(boulder.id)) ?
                    <Button type="primary" icon={<Plus size={16} />} aria-label={t("Add route")} title={t("Add route")} disabled={busy || photo.drawing?.state === "PENDING_PROVISION"}
                      onClick={() => void addRopedLine('ROUTE',boulder.id,photo.id)}/> : null}
                  {photo.canAddProblem && kindsReady && groupKind(boulder.id)==='ROUTE' ?
                    <Button type="primary" icon={<Plus size={16} />} aria-label={t("Add pitch line")} title={t("Add pitch line")} disabled={busy || photo.drawing?.state === "PENDING_PROVISION"}
                      onClick={() => void addRopedLine('PITCH',boulder.id,photo.id)}/> : null}
                  {photo.canAddProblem?<ExistingProblemPicker boulderId={boulder.id} photoId={photo.id} disabled={busy||photo.drawing?.state==='PENDING_PROVISION'}
                    onAttached={async id=>{await reload();await launchEditor(id,photo.id);}}/>:null}
                  {photo.hasTopo && photo.drawing?.capabilities.canOpenEditor ?
                    <Button icon={<PenLine size={16} />} aria-label={t("Open topo editor")} title={t("Open topo editor")} disabled={busy} onClick={() => {
                      // Open on the first unfinished problem; the editor's problem list switches between the rest.
                      const active = photo.drawing!.problems.filter((problem) => problem.archiveState === "ACTIVE")
                        .toSorted((a,b)=>a.stableCode.localeCompare(b.stableCode,undefined,{numeric:true}));
                      const first=active.find(problem=>!problem.complete)??active[0];
                      if(first)void launchEditor(first.id,photo.id);
                    }}/> : null}
                  {photo.canDelete ? <Button danger icon={<Trash2 size={16} />} aria-label={t("Delete photo")} title={t("Delete photo")} disabled={busy}
                    onClick={() => setDeleteTarget(photo.id)}/> : null}
                  {media.capabilities.canAddPhoto && media.capabilities.canDrawTopo && !includeArchived ?
                    <Button icon={<ImagePlus size={16} />} aria-label={t("Replace photo")} title={t("Replace photo")} disabled={busy}
                      onClick={() => { setError(undefined); setReplacementTarget({ photoId: photo.id }); }}/>: null}
                </>}/>
                </>} problems={<>
                    {photo.drawing&&!pending.length?<Space wrap><Tag color="green">{t('{count} completed problems',{count:photo.drawing.completedProblemCount})}</Tag>
                      <Tag>{t('{count} drafts',{count:photo.drawing.draftProblemCount})}</Tag></Space>:null}
                    {photo.drawing && !photo.hasTopo ? <Typography.Text type="secondary">{t("No active problems yet.")}</Typography.Text> : null}
                    {photo.drawing?.state === "PENDING_PROVISION" ? <Typography.Text type="secondary">{t("Preparing topo…")}</Typography.Text> : null}
                  </>}/>;})}
          </Space>,
        }))} />}

    {collaborators.length?<Space wrap aria-label={t("Editors currently working here")}>{collaborators.map(item=>{
      const label=collaboratorLabels.get(item.actor_user_id)??item.actor_user_id;
      return <Tag key={`${item.actor_user_id}:${item.field_key}`} title={label}>
        <Avatar size="small">{label.slice(0,2).toUpperCase()}</Avatar> {label} · {item.field_key.replaceAll("_"," ").toLowerCase()}</Tag>;
    })}</Space>:null}
    {recentActivity.length?<Typography.Text type="secondary" aria-label={t("Recent collaboration activity")}>
      {recentActivity.join(" · ")}</Typography.Text>:null}
    {workflowEditor.sidebarHost&&workflowEditor.target?createPortal(<Space direction="vertical" className="topo-workspace-sidebar" style={{width:'100%'}}>
      <Typography.Text strong>{t('Climbs on this photo')}</Typography.Text>
      {editorProblems.map((problem,index)=><Button key={problem.id} block type={problem.id===workflowEditor.target?.problemId?'primary':'default'}
        aria-current={problem.id===workflowEditor.target?.problemId?'true':undefined} disabled={busy||workflowEditor.target?.closing===true}
        onClick={()=>void launchEditor(problem.id,workflowEditor.target!.photoId)}>
        <span>{problem.problemName?.trim()||t("Problem {number}",{number:problem.number??index+1})}</span>
        <Tag color={problem.complete?'green':'warning'}>{t(problem.id===workflowEditor.target?.problemId&&workflowEditor.target?.closing?'Verifying drawing':problem.complete?'Complete':'Draft')}</Tag></Button>)}
      {editorPhoto?.canAddProblem&&kindsReady?<>
        {editorGroupKind==='ROUTE'?<Button icon={<Plus size={15}/>} disabled={busy||workflowEditor.target.closing} onClick={()=>void addRopedLine('PITCH',editorGroup!.id,editorPhoto.id)}>{t("Add another pitch line")}</Button>:<>
          <Button icon={<Plus size={15}/>} disabled={busy||workflowEditor.target.closing} onClick={()=>void addRopedLine('ROUTE',editorGroup!.id,editorPhoto.id)}>{t("Add another route")}</Button>
          <Button icon={<Plus size={15}/>} disabled={busy||workflowEditor.target.closing} onClick={()=>void addProblem(editorPhoto.id,editorPhoto.drawing)}>{t("Add another problem")}</Button></>}
      </>:null}
      {editorProblem?<ImportedClimbDetails key={editorProblem.id} id={editorProblem.id} online={offline.online} sources={<CatalogSourceDetails recordId={editorProblem.id} online={offline.online}/>}><CollaborativeProblemEditor problem={editorProblem} references={referencesForPhoto(editorPhoto?.id)} onActivity={reload}
        roped={editorProblem.climb&&editorProblem.climb.kind!=='PROBLEM'?{grade:(()=>{const item=ropedItems.get(editorProblem.climb?.id??editorProblem.id);return item?ropedTopoGrade(item.details):undefined;})(),
          gradeVerification:ropedGradeVerification(ropedItems.get(editorProblem.climb?.id??editorProblem.id)),
          onEdit:onEditClimb?()=>onEditClimb(editorProblem.climb?.id??editorProblem.id):undefined}:undefined}/></ImportedClimbDetails>:<Skeleton active/>}
      <Typography.Text type="secondary">{t("A problem is complete when it has a description and a verified drawing. Switching problems saves and verifies the current drawing first.")}</Typography.Text>
      {error?<Alert type="warning" message={tm(error)}/>:null}
    </Space>,workflowEditor.sidebarHost):null}
    <Modal className="workflow-editor" title={t(problemTarget?.problem ? "Edit problem" : "Add problem")} open={problemTarget !== undefined}
      footer={problemTarget?.problem?<Space wrap><Button onClick={()=>setProblemTarget(undefined)}>{t("Close")}</Button>
        <Button icon={<PenLine size={15}/>} onClick={()=>{
          void launchEditor(problemTarget.problem!.id,problemTarget.photoId);setProblemTarget(undefined);
        }}>{t("Open topo editor")}</Button></Space>:<Space wrap><Button onClick={() => setProblemTarget(undefined)} disabled={busy}>{t("Cancel")}</Button>
        <Button loading={busy} onClick={() => void saveProblem(false)}>{t("Save draft")}</Button>
        <Button type="primary" icon={<PenLine size={15} />} loading={busy} onClick={() => void saveProblem(true)}>{t("Save and open topo editor")}</Button></Space>}
      onCancel={() => { if (!busy) setProblemTarget(undefined); }} destroyOnHidden>
      {problemTarget?.problem?<ImportedClimbDetails id={problemTarget.problem.id} online={offline.online} sources={<CatalogSourceDetails recordId={problemTarget.problem.id} online={offline.online}/>}><CollaborativeProblemEditor problem={problemTarget.problem} references={referencesForPhoto(problemTarget.photoId)} onActivity={reload}
        roped={problemTarget.problem.climb&&problemTarget.problem.climb.kind!=='PROBLEM'?{grade:(()=>{const item=ropedItems.get(problemTarget.problem!.climb!.id);return item?ropedTopoGrade(item.details):undefined;})(),
          gradeVerification:ropedGradeVerification(ropedItems.get(problemTarget.problem!.climb!.id)),
          onEdit:onEditClimb?()=>onEditClimb(problemTarget.problem!.climb!.id):undefined}:undefined}/></ImportedClimbDetails>:
        <Form<LineFields> form={lineForm} layout="vertical"><TopoProblemFields draft references={referencesForPhoto(problemTarget?.photoId)} /></Form>}
    </Modal>

    <Modal title={t("{action} problem",{action:t(archiveTarget?.restore ? "Restore" : "Archive")})}
      open={archiveTarget !== undefined} okText={t(archiveTarget?.restore ? "Restore" : "Archive")}
      okButtonProps={{ danger: !archiveTarget?.restore }} confirmLoading={busy} onOk={() => void mutateLifecycle()}
      onCancel={() => { if (!busy) { setArchiveTarget(undefined); archiveForm.resetFields(); } }} destroyOnHidden>
      <Form<ArchiveFields> form={archiveForm} layout="vertical">
        <Form.Item name="reason" label={t("Reason")} rules={[{ required: true, whitespace: true, max: 2000 }]}>
          <Input.TextArea autoFocus rows={4} />
        </Form.Item>
      </Form>
    </Modal>


    <Modal title={t("Delete photo")} open={deleteTarget !== undefined} okText={t("Delete photo")} okButtonProps={{ danger: true }}
      confirmLoading={busy} onOk={() => void submitDelete()}
      onCancel={() => { if (!busy) { setDeleteTarget(undefined); deleteForm.resetFields(); } }} destroyOnHidden>
      <Form<DeleteFields> form={deleteForm} layout="vertical">
        <Form.Item name="reason" label={t("Deletion reason")} rules={[{ required: true, whitespace: true, max: 2000 }]}>
          <Input.TextArea autoFocus rows={4} />
        </Form.Item>
      </Form>
    </Modal>

    <Modal className="workflow-editor" title={t("Replace photo")} open={replacementTarget !== undefined} footer={null}
      onCancel={() => { if (!busy && !replacementUploading) setReplacementTarget(undefined); }} destroyOnHidden>
      <Space direction="vertical" className="site-detail-stack">
        <Alert type="warning" showIcon message={t("Every active problem on this photo must be redrawn")}
          description={t("The current photo and topo stay visible until all new lines are verified and you confirm. You can close this window and resume later.")} />
        {!replacementTarget?.draft ? <Button type="primary" loading={busy} onClick={() => void startReplacement()}>
          {t("Start replacement")}</Button> : <>
          <Typography.Text>{t("Active problems to redraw: {count}",{count:replacementTarget.draft.activeProblemCount})}</Typography.Text>
          {replacementTarget.draft.state === "AWAITING_UPLOAD" ? <>
            <PhotoSourcePicker label="Replacement photo selection" inputLabel="Choose replacement photo"
              disabled={replacementUploading||busy} onFiles={files=>uploadReplacement(files[0])}/>
            {replacementUploading ? <Typography.Text>{t("Uploading and verifying photo…")}</Typography.Text> : null}
          </> : null}
          {replacementTarget.draft.state === "REDRAWING" ? <>
            {!replacementTarget.draft.candidateDrawingId ?
              <Button loading={busy} onClick={() => void changeReplacement("prepare")}>{t("Prepare blank topo")}</Button> : <>
                <Typography.Text>{t("Draw each route on the new photo, then close every editor.")}</Typography.Text>
                {replacementTarget.draft.problems.map((problem) =>
                  <Button key={problem.sourceProblemId} icon={<PenLine size={15} />}
                    disabled={!problem.candidateProblemId || busy} onClick={() => {
                      void launchEditor(problem.candidateProblemId!,replacementTarget.draft?.candidatePhotoId??undefined).catch((caught) => {
                        setError(caught instanceof Error ? caught.message : "Could not open topo editor");
                      });
                    }}>{problem.problemName}</Button>)}
              </>}
          </> : null}
          {replacementTarget.draft.state === "PUBLISHING" || replacementTarget.draft.state === "CATALOG_PUBLISHED" ?
            <Typography.Text>{t("Publication is in progress. Retry confirmation to finish.")}</Typography.Text> : null}
          <Space wrap>
            {replacementTarget.draft.candidateDrawingId ?
              <Button type="primary" loading={busy} onClick={() => void changeReplacement("confirm")}>{t("Confirm replacement")}</Button> : null}
            <Button disabled={busy} onClick={() => void changeReplacement("refresh")}>{t("Refresh status")}</Button>
            {["AWAITING_UPLOAD", "REDRAWING"].includes(replacementTarget.draft.state) ?
              <Button danger disabled={busy || replacementUploading} onClick={() => void changeReplacement("cancel")}>{t("Cancel replacement")}</Button> : null}
          </Space>
        </>}
      </Space>
    </Modal>
  </Space>;
}

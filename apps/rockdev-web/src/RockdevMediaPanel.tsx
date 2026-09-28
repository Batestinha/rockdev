import type {
  CharacteristicReadValue,
  RockdevPlaceMediaResponseV4,
  RockdevProblemRecordV2,
  RockdevPhotoReplacementDraft,
  RockdevPhotoRecord,
} from "@topomare/rockdev-contracts";
import {
  Alert, Avatar, Button, Card, Collapse, Empty, Form, Image, Input, Modal, Skeleton, Space, Tag, Typography,
} from "antd";
import { Archive, ExternalLink, ImagePlus, Mountain, PenLine, Plus, RotateCcw, Trash2 } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { BoulderPhotoUploads } from "./BoulderPhotoUploads.js";
import { useUploadedPhotoRevision } from "./PhotoUploads.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {SavedProblemDetails} from "./SavedProblemDetails.js";
import {OfflinePhotoReplacementCapture} from "./OfflinePhotoReplacement.js";
import {OfflinePhotoMarkup} from "./OfflinePhotoMarkup.js";
import {IncrementalSha256} from "./sha256-incremental.js";
import {
  RockdevMediaRequestError, archiveProblem, authorizeTopoPreview, beginPhotoReplacement,
  cancelPhotoReplacement, completePhotoUpload, confirmPhotoReplacement, createProblem,
  createProblemOnPhoto, createReplacementPhotoUpload, deletePhoto, launchProblemEditor,
  loadPlaceMediaV4, photoDeclaration, preparePhotoReplacement, putPhotoUpload,
  readPhotoReplacement, restoreProblem, updateProblem,
} from "./media-api.js";
import {CollaborativeProblemEditor} from "./CollaborativeProblemEditor.js";
import {collaborationActivityLabel,currentCollaborators,subscribePlaceCollaboration} from "./place-collaboration-stream.js";
import {loadActorLabels} from "./actor-labels-api.js";
import {
  CharacteristicTags, TopoProblemFields, problemCharacteristicFields, problemCharacteristicMutations, type LineFields,
} from "./TopoProblemDetails.js";

interface DeleteFields { reason: string }
interface ArchiveFields { reason: string }
type Drawing = NonNullable<RockdevPlaceMediaResponseV4["boulders"][number]["photos"][number]["drawing"]>;

function reserveEditorTab(): Window | null {
  const tab = window.open("about:blank", "_blank");
  if (!tab) return null;
  tab.opener = null;
  tab.document.title = "Opening problem…";
  tab.document.body.textContent = "Opening problem…";
  tab.document.body.style.cssText = "font:18px system-ui;padding:40px;line-height:1.6";
  return tab;
}

function Preview({ photoId, alt, revisionId, updating, lineMissing }: {
  photoId: string; alt: string; revisionId?: string; updating: boolean; lineMissing: boolean;
}) {
  const [url, setUrl] = useState<string>();
  const [error, setError] = useState<string>();
  const [retry, setRetry] = useState(0);
  useEffect(() => {
    let active = true;
    setUrl(undefined); setError(undefined);
    void authorizeTopoPreview(photoId).then((authorization) => {
      if (active) { setUrl(authorization.url); setError(undefined); }
    }).catch((caught) => {
      if (active) setError(caught instanceof Error ? caught.message : "Preview unavailable");
    });
    return () => { active = false; };
  }, [photoId, revisionId, retry]);
  return <div className="topo-preview">
    {url ? <Image src={url} alt={alt} className="boulder-photo" referrerPolicy="no-referrer"
      preview={{ mask: "Open large viewer" }} /> : error ? <Alert type="warning" message="Preview unavailable" description={error}
        action={<Button onClick={() => setRetry(value => value + 1)}>Retry preview</Button>} /> : <Skeleton.Image active />}
    {updating ? <Typography.Text type="secondary">Updating preview…</Typography.Text> : null}
    {lineMissing ? <Typography.Text type="secondary">No route line is visible yet. Open topo editor to draw it.</Typography.Text> : null}
  </div>;
}

function SavedPhoto({photo,boulderName,boulderId}:{photo:RockdevPhotoRecord;boulderName:string;boulderId:string}){
  const offline=useRockdevOffline();
  const [url,setUrl]=useState<string>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false);
  useEffect(()=>()=>{if(url)URL.revokeObjectURL(url);},[url]);
  const open=async()=>{
    setBusy(true);setError(undefined);
    try{
      const bytes=await offline.protectedObject(photo.id);
      if(!bytes)throw new Error("This photo has not finished saving on this device");
      if(new IncrementalSha256().update(bytes).digestHex()!==photo.blobSha256)
        throw new Error("This saved photo failed its integrity check. Save the original again when connected.");
      setUrl(URL.createObjectURL(new Blob([Uint8Array.from(bytes)],{type:photo.mimeType})));
    }catch(caught){setError(caught instanceof Error?caught.message:"Saved photo is unavailable");}
    finally{setBusy(false);}
  };
  return <Card size="small" aria-label={`Saved photo for ${boulderName}`}>
    <Space direction="vertical" className="site-detail-stack">
      <Typography.Text>{new Date(photo.capturedAt).toLocaleDateString()} · {photo.width} × {photo.height} px</Typography.Text>
      {url?<Image src={url} alt={`Saved photo for ${boulderName}`} className="boulder-photo"/>:
        <Button loading={busy} onClick={()=>void open()}>Open saved photo</Button>}
      {error?<Alert type="warning" message={error}/>:null}
      {url?<OfflinePhotoMarkup image={{sha256:photo.blobSha256,width:photo.width,height:photo.height}}
        reference={{referenceKind:"PHOTO",photoId:photo.id}} url={url}/>:null}
      <OfflinePhotoReplacementCapture photoId={photo.id} boulderId={boulderId}/>
      {offline.snapshot?.workspace.schemaVersion===12?offline.snapshot.workspace.fieldProblems.filter(problem=>problem.photoId===photo.id)
        .map(problem=><SavedProblemDetails key={problem.problemId} problem={problem}/>):null}
    </Space>
  </Card>;
}

function ProblemCard({ problem, number, busy, onEdit, onArchive, onRestore }: {
  problem: RockdevProblemRecordV2; number?:number; busy: boolean; onEdit: () => void; onArchive: () => void; onRestore: () => void;
}) {
  const name=number&&!problem.problemName?.trim()?`Problem ${number}`:problem.presentationName;
  return <Card size="small" className="topo-problem-details" aria-label={name}>
    <Space direction="vertical" className="site-detail-stack" size="small">
      <Space wrap>{number&&problem.problemName?.trim()?<Tag color="gold">{number}</Tag>:null}<Typography.Text strong>{name}</Typography.Text>
        {problem.gradeValue ? <Tag color="blue">Font {problem.gradeValue}</Tag> : null}
        {problem.archiveState === "ARCHIVED" ? <Tag>Archived</Tag> : null}
        {problem.archiveState === "ACTIVE" && problem.lineDrawn === false ? <Tag color="warning">No visible line</Tag> : null}
        {problem.catalogState === "ATTENTION_REQUIRED" ? <Tag color="warning">Sync needs curator attention</Tag> : null}
      </Space>
      <Typography.Text strong>Start, top, and other constraints</Typography.Text>
      <Typography.Paragraph className="problem-constraints">{problem.description}</Typography.Paragraph>
      <CharacteristicTags values={problem.characteristics} />
      {problem.editorLease.state === "HELD" ? <Typography.Text type="secondary">
        {problem.editorLease.editorDisplayName ?? "Another person"} is editing this problem.
      </Typography.Text> : null}
      <Space wrap>
        {problem.archiveState === "ACTIVE" && problem.capabilities.canEditProblem ?
          <Button icon={<PenLine size={15} />} disabled={busy} onClick={onEdit}>Edit problem</Button> : null}
        {problem.archiveState === "ACTIVE" && problem.capabilities.canArchiveProblem ?
          <Button danger icon={<Archive size={15} />} disabled={busy} onClick={onArchive}>Archive problem</Button> : null}
        {problem.archiveState === "ARCHIVED" && problem.capabilities.canRestoreProblem ?
          <Button icon={<RotateCcw size={15} />} disabled={busy} onClick={onRestore}>Restore problem</Button> : null}
      </Space>
    </Space>
  </Card>;
}

export function RockdevMediaPanel({
  placeId, refreshVersion = 0, drawpileConfigurationError, compact = false, includeArchived = false,
}: {
  placeId: string; compact?: boolean; refreshVersion?: number; drawpileClientOrigin?: string;
  drawpileConfigurationError?: string; includeArchived?: boolean;
}) {
  const [media, setMedia] = useState<RockdevPlaceMediaResponseV4>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [editorError, setEditorError] = useState<string>();
  const [reloadVersion, setReloadVersion] = useState(0);
  const [collaborators,setCollaborators]=useState<{actor_user_id:string;field_key:string}[]>([]);
  const [collaboratorLabels,setCollaboratorLabels]=useState<Map<string,string>>(new Map());
  const [recentActivity,setRecentActivity]=useState<string[]>([]);
  const [problemTarget, setProblemTarget] = useState<{ drawing?: Drawing; photoId: string; problem?: RockdevProblemRecordV2 }>();
  const [editorChoices, setEditorChoices] = useState<RockdevProblemRecordV2[]>();
  const [deleteTarget, setDeleteTarget] = useState<string>();
  const [archiveTarget, setArchiveTarget] = useState<{ id: string; restore: boolean }>();
  const [replacementTarget, setReplacementTarget] = useState<{ photoId: string; draft?: RockdevPhotoReplacementDraft }>();
  const [replacementUploading, setReplacementUploading] = useState(false);
  const [lineForm] = Form.useForm<LineFields>();
  const [deleteForm] = Form.useForm<DeleteFields>();
  const [archiveForm] = Form.useForm<ArchiveFields>();
  const editorTab = useRef<Window | null>(null);
  const pendingProblemSave = useRef<{ key: string; mutationId: string; observedAt: string } | undefined>(undefined);
  const mediaScope = useRef({ placeId, includeArchived });
  const offline = useRockdevOffline();
  const uploadedRevision = useUploadedPhotoRevision();
  const reload = useCallback(() => setReloadVersion((value) => value + 1), []);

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
    void loadPlaceMediaV4(placeId, controller.signal, {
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

  const openProblem = (photoId: string, drawing?: Drawing, problem?: RockdevProblemRecordV2) => {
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

  const launchEditor = async (problemId: string, tab: Window | null) => {
    setEditorError(undefined);
    try {
      for (let attempt = 0; attempt < 60; attempt += 1) {
        try {
        const launch = await launchProblemEditor(problemId);
        if (!tab || tab.closed) throw new Error("The editor tab was blocked. Allow pop-ups and choose Save and open topo editor again.");
        tab.location.replace(launch.editorUrl); editorTab.current = null; return;
        } catch (caught) {
          if (!(caught instanceof RockdevMediaRequestError) || caught.code !== "drawing_unavailable" || attempt === 59) throw caught;
          await new Promise((resolve) => window.setTimeout(resolve, 2_000));
        }
      }
    } catch (caught) {
      if (tab && !tab.closed) tab.close();
      editorTab.current = null;
      setEditorError(caught instanceof Error ? caught.message : "Could not open topo editor");
    }
  };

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
    const tab = editLine ? reserveEditorTab() : null;
    if (editLine) editorTab.current = tab;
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
      const result = await (problemTarget.drawing ? createProblem(problemTarget.drawing.id, {
        mutationId, problemName,
        ...(gradeValue ? { gradeSystem: "Font" as const, gradeValue } : {}),
        description: values.description.trim(), observedAt,
        characteristics: problemCharacteristicMutations(values),
      }) : createProblemOnPhoto(problemTarget.photoId, {
        mutationId, problemName,
        ...(gradeValue ? { gradeSystem: "Font" as const, gradeValue } : {}),
        description: values.description.trim(), observedAt,
        characteristics: problemCharacteristicMutations(values),
      }));
      pendingProblemSave.current = undefined;
      setProblemTarget(undefined); lineForm.resetFields(); reload();
      if (editLine) await launchEditor(result.problemId, tab);
    } catch (caught) {
      if (tab && !tab.closed) tab.close(); editorTab.current = null;
      setError(caught instanceof Error ? caught.message : "Could not save the problem");
    } finally { setBusy(false); }
  };

  const mutateLifecycle = async () => {
    if (!archiveTarget) return;
    const values = await archiveForm.validateFields();
    setBusy(true); setError(undefined);
    try {
      await (archiveTarget.restore ? restoreProblem : archiveProblem)(archiveTarget.id, values.reason);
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
      {!compact?<Typography.Title level={4}>Saved photos</Typography.Title>:null}
      {boulders.length===0?<Empty description="No protected photos were saved for this place. Connect and save photos for its map area."/>:
        boulders.map(boulder=><Card key={boulder.id} size="small" title={`${boulder.name} · ${boulder.photos.length} photos`}>
          <BoulderPhotoUploads boulderId={boulder.id} canAdd={false} available={true} photos={boulder.photos}/>
          {boulder.photos.length?boulder.photos.map(photo=><SavedPhoto key={photo.id} photo={photo} boulderName={boulder.name} boulderId={boulder.id}/>):
            <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No photos for this boulder"/>}
        </Card>)}
      <Typography.Text type="secondary">Saved originals and problem details are available offline.</Typography.Text>
    </Space>;
  }

  return <Space direction="vertical" size="middle" className="site-detail-stack">
    {!compact ? <Typography.Title level={4}>Photos &amp; Topos</Typography.Title> : null}
    {error ? <Alert type="error" showIcon message="Photo and topo request failed" description={error}
      action={<Button onClick={reload} disabled={!offline.online} loading={loading}>Retry</Button>} /> : null}
    {editorError ? <Alert type="error" showIcon message="Problem editor could not open" description={editorError}
      closable onClose={() => setEditorError(undefined)} /> : null}
    {!offline.online ? null : drawpileConfigurationError ? <Alert type="warning" showIcon message="Problem editor unavailable" description={drawpileConfigurationError} /> : null}
    {archivedCount > 0 && !includeArchived ? <Button icon={<Archive size={16} />} onClick={() => {
      const url = new URL(window.location.href); url.searchParams.set("view", "browse");
      url.searchParams.set("archive", "ARCHIVED"); url.searchParams.set("boulder", media!.boulders.find((boulder) => boulder.archivedTopoCount > 0)!.id);
      window.history.pushState({}, "", url); window.dispatchEvent(new PopStateEvent("popstate"));
    }}>Browse archived problems</Button> : null}
    {!media ? null : media.boulders.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No boulders have been accepted for this location." /> :
      <Collapse {...(compact || media.scopeKind === "BOULDER" ? { defaultActiveKey: media.boulders.map((boulder) => boulder.id) } : {})}
        items={media.boulders.map((boulder) => ({ key: boulder.id,
          label: <Space wrap><Mountain size={17} /><span>{boulder.name}</span><Tag>{boulder.photos.length} photos</Tag></Space>,
          children: <Space direction="vertical" size="middle" className="site-detail-stack">
            {boulder.notes ? <Typography.Paragraph>{boulder.notes}</Typography.Paragraph> : null}
            {boulder.characteristics.length ? <CharacteristicTags values={boulder.characteristics as CharacteristicReadValue[]} /> : null}
            <BoulderPhotoUploads boulderId={boulder.id} canAdd={media.capabilities.canAddPhoto}
              available={media.acceptsNewBoulderMedia} photos={[]} />
            {boulder.photos.length === 0 ? <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No photos yet." /> :
              boulder.photos.map((photo) => <Card key={photo.id} size="small" className="photo-card">
                <Space wrap className="photo-card-actions">
                  {photo.canAddProblem ?
                    <Button type="primary" icon={<Plus size={16} />} disabled={busy || photo.drawing?.state === "PENDING_PROVISION"}
                      onClick={() => openProblem(photo.id, photo.drawing)}>Add problem</Button> : null}
                  {photo.hasTopo && photo.drawing?.capabilities.canOpenEditor ?
                    <Button icon={<ExternalLink size={16} />} disabled={busy} onClick={() => {
                      const active = photo.drawing!.problems.filter((problem) => problem.archiveState === "ACTIVE");
                      if (active.length === 1) {
                        const tab = reserveEditorTab();
                        void launchEditor(active[0]!.id, tab).catch((caught) => {
                          if (tab && !tab.closed) tab.close();
                          setError(caught instanceof Error ? caught.message : "Could not open topo editor");
                        });
                      } else setEditorChoices(active);
                    }}>Open topo editor</Button> : null}
                  {photo.canDelete ? <Button danger icon={<Trash2 size={16} />} disabled={busy}
                    onClick={() => setDeleteTarget(photo.id)}>Delete photo</Button> : null}
                  {media.capabilities.canAddPhoto && media.capabilities.canDrawTopo && !includeArchived ?
                    <Button icon={<ImagePlus size={16} />} disabled={busy}
                      onClick={() => { setError(undefined); setReplacementTarget({ photoId: photo.id }); }}>
                      Replace photo</Button> : null}
                </Space>
                <div className="photo-card-grid">
                  <Preview photoId={photo.id} alt={`Topo preview for ${boulder.name}`}
                    {...(photo.currentPreviewRevisionId ? { revisionId: photo.currentPreviewRevisionId } : {})}
                    updating={photo.drawing?.previewUpdating ?? false}
                    lineMissing={!!photo.hasTopo && !!photo.drawing?.problems.length &&
                      photo.drawing.problems.every((problem) => problem.lineDrawn === false)} />
                  <Space direction="vertical" className="site-detail-stack">
                    {photo.drawing?.problems.toSorted((a,b)=>a.stableCode.localeCompare(b.stableCode,undefined,{numeric:true})).map((problem) =>
                      <ProblemCard key={problem.id} problem={problem}
                      {...(problem.archiveState==='ACTIVE'?{number:photo.drawing!.problems.filter(candidate=>candidate.archiveState==='ACTIVE'&&
                        candidate.stableCode.localeCompare(problem.stableCode,undefined,{numeric:true})<=0).length}:{})} busy={busy}
                      onEdit={() => openProblem(photo.id, photo.drawing!, problem)}
                      onArchive={() => setArchiveTarget({ id: problem.id, restore: false })}
                      onRestore={() => setArchiveTarget({ id: problem.id, restore: true })} />)}
                    {photo.drawing && !photo.hasTopo ? <Typography.Text type="secondary">No active problems yet.</Typography.Text> : null}
                    {photo.drawing?.state === "PENDING_PROVISION" ? <Typography.Text type="secondary">Preparing topo…</Typography.Text> : null}
                  </Space>
                </div>
              </Card>)}
          </Space>,
        }))} />}

    {collaborators.length?<Space wrap aria-label="Editors currently working here">{collaborators.map(item=>{
      const label=collaboratorLabels.get(item.actor_user_id)??item.actor_user_id;
      return <Tag key={`${item.actor_user_id}:${item.field_key}`} title={label}>
        <Avatar size="small">{label.slice(0,2).toUpperCase()}</Avatar> {label} · {item.field_key.replaceAll("_"," ").toLowerCase()}</Tag>;
    })}</Space>:null}
    {recentActivity.length?<Typography.Text type="secondary" aria-label="Recent collaboration activity">
      {recentActivity.join(" · ")}</Typography.Text>:null}
    <Modal title={problemTarget?.problem ? "Edit problem" : "Add problem"} open={problemTarget !== undefined}
      footer={problemTarget?.problem?<Space><Button onClick={()=>setProblemTarget(undefined)}>Close</Button>
        <Button icon={<ExternalLink size={15}/>} onClick={()=>{
          const tab=reserveEditorTab();void launchEditor(problemTarget.problem!.id,tab);
        }}>Open topo editor</Button></Space>:<Space><Button onClick={() => setProblemTarget(undefined)} disabled={busy}>Cancel</Button>
        <Button type="primary" loading={busy} onClick={() => void saveProblem(false)}>Save changes</Button>
        <Button type="primary" icon={<ExternalLink size={15} />} loading={busy} onClick={() => void saveProblem(true)}>Save and open topo editor</Button></Space>}
      onCancel={() => { if (!busy) setProblemTarget(undefined); }} destroyOnHidden>
      {problemTarget?.problem?<CollaborativeProblemEditor problem={problemTarget.problem} onActivity={reload}/>:
        <Form<LineFields> form={lineForm} layout="vertical"><TopoProblemFields /></Form>}
    </Modal>

    <Modal title={`${archiveTarget?.restore ? "Restore" : "Archive"} problem`}
      open={archiveTarget !== undefined} okText={archiveTarget?.restore ? "Restore" : "Archive"}
      okButtonProps={{ danger: !archiveTarget?.restore }} confirmLoading={busy} onOk={() => void mutateLifecycle()}
      onCancel={() => { if (!busy) { setArchiveTarget(undefined); archiveForm.resetFields(); } }} destroyOnHidden>
      <Form<ArchiveFields> form={archiveForm} layout="vertical">
        <Form.Item name="reason" label="Reason" rules={[{ required: true, whitespace: true, max: 2000 }]}>
          <Input.TextArea autoFocus rows={4} />
        </Form.Item>
      </Form>
    </Modal>

    <Modal title="Choose a problem to edit" open={editorChoices !== undefined} footer={null}
      onCancel={() => setEditorChoices(undefined)} destroyOnHidden>
      <Space direction="vertical" className="site-detail-stack">
        {editorChoices?.map((problem) => <Button key={problem.id} icon={<ExternalLink size={15} />}
          onClick={() => {
            const tab = reserveEditorTab();
            setEditorChoices(undefined);
            void launchEditor(problem.id, tab).catch((caught) => {
              if (tab && !tab.closed) tab.close();
              setError(caught instanceof Error ? caught.message : "Could not open topo editor");
            });
          }}>{problem.presentationName}</Button>)}
      </Space>
    </Modal>

    <Modal title="Delete photo" open={deleteTarget !== undefined} okText="Delete photo" okButtonProps={{ danger: true }}
      confirmLoading={busy} onOk={() => void submitDelete()}
      onCancel={() => { if (!busy) { setDeleteTarget(undefined); deleteForm.resetFields(); } }} destroyOnHidden>
      <Form<DeleteFields> form={deleteForm} layout="vertical">
        <Form.Item name="reason" label="Deletion reason" rules={[{ required: true, whitespace: true, max: 2000 }]}>
          <Input.TextArea autoFocus rows={4} />
        </Form.Item>
      </Form>
    </Modal>

    <Modal title="Replace photo" open={replacementTarget !== undefined} footer={null}
      onCancel={() => { if (!busy && !replacementUploading) setReplacementTarget(undefined); }} destroyOnHidden>
      <Space direction="vertical" className="site-detail-stack">
        <Alert type="warning" showIcon message="Every active problem on this photo must be redrawn"
          description="The current photo and topo stay visible until all new lines are verified and you confirm. You can close this window and resume later." />
        {!replacementTarget?.draft ? <Button type="primary" loading={busy} onClick={() => void startReplacement()}>
          Start replacement</Button> : <>
          <Typography.Text>Active problems to redraw: {replacementTarget.draft.activeProblemCount}</Typography.Text>
          {replacementTarget.draft.state === "AWAITING_UPLOAD" ? <>
            <label htmlFor="replacement-photo-file">Choose replacement photo</label>
            <input id="replacement-photo-file" type="file" accept="image/jpeg,image/png,image/webp"
              disabled={replacementUploading || busy} onChange={(event) => {
                void uploadReplacement(event.target.files?.[0]); event.target.value = "";
              }} />
            {replacementUploading ? <Typography.Text>Uploading and verifying photo…</Typography.Text> : null}
          </> : null}
          {replacementTarget.draft.state === "REDRAWING" ? <>
            {!replacementTarget.draft.candidateDrawingId ?
              <Button loading={busy} onClick={() => void changeReplacement("prepare")}>Prepare blank topo</Button> : <>
                <Typography.Text>Draw each route on the new photo, then close every editor.</Typography.Text>
                {replacementTarget.draft.problems.map((problem) =>
                  <Button key={problem.sourceProblemId} icon={<ExternalLink size={15} />}
                    disabled={!problem.candidateProblemId || busy} onClick={() => {
                      const tab = reserveEditorTab();
                      void launchEditor(problem.candidateProblemId!, tab).catch((caught) => {
                        if (tab && !tab.closed) tab.close();
                        setError(caught instanceof Error ? caught.message : "Could not open topo editor");
                      });
                    }}>{problem.problemName}</Button>)}
              </>}
          </> : null}
          {replacementTarget.draft.state === "PUBLISHING" || replacementTarget.draft.state === "CATALOG_PUBLISHED" ?
            <Typography.Text>Publication is in progress. Retry confirmation to finish.</Typography.Text> : null}
          <Space wrap>
            {replacementTarget.draft.candidateDrawingId ?
              <Button type="primary" loading={busy} onClick={() => void changeReplacement("confirm")}>Confirm replacement</Button> : null}
            <Button disabled={busy} onClick={() => void changeReplacement("refresh")}>Refresh status</Button>
            {["AWAITING_UPLOAD", "REDRAWING"].includes(replacementTarget.draft.state) ?
              <Button danger disabled={busy || replacementUploading} onClick={() => void changeReplacement("cancel")}>Cancel replacement</Button> : null}
          </Space>
        </>}
      </Space>
    </Modal>
  </Space>;
}

import type {
  CharacteristicFilter,
  CharacteristicMutationValue,
  CharacteristicReadValue,
  CharacteristicStars,
  RockdevPlaceMediaResponse,
  RockdevPhotoRecord,
  RockdevTopoLineRecord,
} from "@topomare/rockdev-contracts";
import {
  RockdevPlaceMediaResponseSchema,
  matchesCharacteristicFilters,
} from "@topomare/rockdev-contracts";
import {
  Alert,
  Button,
  Card,
  Collapse,
  Empty,
  Form,
  Image,
  Input,
  InputNumber,
  Modal,
  Select,
  Skeleton,
  Space,
  Tag,
  Typography,
} from "antd";
import {
  ExternalLink,
  FileCheck2,
  Layers3,
  Mountain,
  PenLine,
  Plus,
  Search,
  Trash2,
} from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { drawpileSessionUrl } from "./config.js";
import { BoulderPhotoUploads } from "./BoulderPhotoUploads.js";
import { useUploadedPhotoRevision } from "./PhotoUploads.js";
import { useRockdevOffline } from "./RockdevOfflineContext.js";
import {
  RockdevMediaRequestError,
  authorizePhotoRead,
  createTopoLine,
  patchTopoCharacteristics,
  updateTopoLine,
  deletePhoto,
  loadPlaceMedia,
  requestDrawingExport,
  startTopo,
} from "./media-api.js";

import {
  TopoProblemFields,
  TopoProblemDetails,
  CharacteristicTags,
  starOptions,
  problemCharacteristicFields,
  problemCharacteristicMutations,
  problemMetadataChanged,
  type LineFields,
} from "./TopoProblemDetails.js";

function reserveTopoTab(): Window | null {
  const tab=window.open("about:blank","_blank");
  if(tab){
    tab.opener=null;
    tab.document.title="Preparing topo…";
    tab.document.body.textContent="Preparing your photo and problem layer. Drawpile will open here when ready.";
    tab.document.body.style.cssText="font:18px system-ui;padding:40px;line-height:1.6";
  }
  return tab;
}

function updatePreparingTab(tab: Window | null, message: string) {
  // A user may have navigated or closed the reserved tab while preparation ran.
  try { if (tab && !tab.closed) tab.document.body.textContent = message; } catch { /* Keep the status visible in RockDev. */ }
}

interface DeleteFields {
  reason: string;
}

type MediaResponse = RockdevPlaceMediaResponse;
type MediaBoulder = MediaResponse["boulders"][number];
type PhotoAuthorization = Awaited<ReturnType<typeof authorizePhotoRead>>;

function mediaBoulderCharacteristics(boulder: MediaBoulder): readonly CharacteristicReadValue[] {
  const characteristics=(boulder as MediaBoulder&{characteristics?:unknown}).characteristics;
  return Array.isArray(characteristics)?characteristics as CharacteristicReadValue[]:[];
}

export function RockdevMediaPanel({
  placeId,
  refreshVersion=0,
  drawpileClientOrigin,
  drawpileConfigurationError,
  compact = false,
}: {
  placeId: string;
  compact?: boolean;
  refreshVersion?:number;
  drawpileClientOrigin?: string;
  drawpileConfigurationError?: string;
}) {
  const scopeId = placeId;
  const [media, setMedia] = useState<MediaResponse>();
  const [photoUrls, setPhotoUrls] = useState<Record<string, string>>({});
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string>();
  const [notice,setNotice]=useState<string>();
  const [queuedProblemIds,setQueuedProblemIds]=useState<Set<string>>(()=>new Set());
  const [mediaQuery, setMediaQuery] = useState("");
  const [problemFilterKeys,setProblemFilterKeys]=useState<Array<"LANDING"|"HIGHBALL"|"TIDE_DEPENDENT">>([]);
  const [landingStars,setLandingStars]=useState<CharacteristicStars[]>([]);
  const [minimumHighballHeight,setMinimumHighballHeight]=useState<number>();
  const [usableTideHeight,setUsableTideHeight]=useState<number>();
  const problemCharacteristicFilters=useMemo<CharacteristicFilter[]>(()=>problemFilterKeys.map(key=>key==="LANDING"
    ?{key,...(landingStars.length?{acceptedStars:landingStars}:{})}:key==="HIGHBALL"
      ?{key,...(minimumHighballHeight!==undefined?{minimumKnownHeightMetres:minimumHighballHeight}:{})}
      :{key,...(usableTideHeight!==undefined?{usableAtHeightMetres:usableTideHeight}:{})}),
  [problemFilterKeys,landingStars,minimumHighballHeight,usableTideHeight]);
  const [reloadVersion, setReloadVersion] = useState(0);
  const [deleteTarget, setDeleteTarget] = useState<RockdevPhotoRecord>();
  const [lineDocumentId, setLineDocumentId] = useState<string>();
  const [editingLine,setEditingLine]=useState<RockdevTopoLineRecord>();
  const [metadataConflict, setMetadataConflict] = useState(false);
  const [launch,setLaunch]=useState<{documentId:string;lineId:string;state:"PREPARING"|"BLOCKED"|"FAILED";message?:string}>();
  const launchTab=useRef<Window|null>(null);
  const photoAuthorizations = useRef<Record<string, PhotoAuthorization>>({});
  const [lineForm] = Form.useForm<LineFields>();
  const [deleteForm] = Form.useForm<DeleteFields>();
  const offline = useRockdevOffline();
  const offlineProblems=useMemo(()=>offline.snapshot?.workspace.schemaVersion===9
    ?new Map(offline.snapshot.workspace.problems.map(problem=>[problem.problemId,problem] as const))
    :new Map(),[offline.snapshot]);
  const projectedLine=useCallback((line:RockdevTopoLineRecord):RockdevTopoLineRecord=>{
    if(offline.online)return line;
    const problem=offlineProblems.get(line.id);
    return problem?{...line,problemName:problem.name,label:problem.name,metadataRevision:problem.metadataRevision,
      characteristics:problem.characteristics}:line;
  },[offline.online,offlineProblems]);
  const uploadedRevision = useUploadedPhotoRevision();
  const reload = useCallback(() => setReloadVersion((value) => value + 1), []);

  useEffect(() => { setMediaQuery(""); }, [scopeId]);
  useEffect(() => {
    photoAuthorizations.current = {};
    setPhotoUrls({});
  }, [placeId]);

  const cacheSelectedMedia = useCallback(async (next: MediaResponse) => {
    await offline.cachePlaceMedia(placeId, RockdevPlaceMediaResponseSchema.parse(next));
  }, [offline, placeId]);

  useEffect(() => {
    if (!offline.online) {
      const cached = offline.snapshot?.mediaByPlace[placeId];
      setMedia(cached);
      setLoading(false);
      setError(cached ? undefined : "This assigned place's media was not saved before going offline.");
      if (cached) {
        void Promise.all(cached.boulders.flatMap((boulder) => boulder.photos).map(async (photo) => {
          const bytes = await offline.protectedObject(photo.id);
          return bytes ? [
            photo.id,
            URL.createObjectURL(new Blob([Uint8Array.from(bytes)], { type: photo.mimeType })),
          ] as const
            : undefined;
        })).then((items) => setPhotoUrls(Object.fromEntries(items.filter(
          (item): item is readonly [string, string] => item !== undefined,
        ))));
      }
      return;
    }
    const controller = new AbortController();
    let authorizationRefreshTimer: number | undefined;
    setLoading(true);
    setError(undefined);
    const load=loadPlaceMedia(placeId,controller.signal,{boulderCharacteristicFilters:[],problemCharacteristicFilters});
    void load
      .then(async (result) => {
        if (controller.signal.aborted) return;
        setMedia(result);
        void cacheSelectedMedia(result).catch(() => undefined);
        const photos = result.boulders.flatMap((boulder) => boulder.photos);
        const photoIds = new Set(photos.map((photo) => photo.id));
        for (const id of Object.keys(photoAuthorizations.current)) {
          if (!photoIds.has(id)) delete photoAuthorizations.current[id];
        }
        const authorizedUrls: Array<readonly [string, string]> = [];
        for (const photo of photos) {
          if (controller.signal.aborted) return;
          let authorization = photoAuthorizations.current[photo.id];
          if (!authorization || Date.parse(authorization.expiresAt) <= Date.now() + 30_000) {
            try {
              authorization = await authorizePhotoRead(photo.id);
              photoAuthorizations.current[photo.id] = authorization;
            } catch {
              if (!authorization || Date.parse(authorization.expiresAt) <= Date.now()) continue;
            }
          }
          if (controller.signal.aborted) return;
          authorizedUrls.push([photo.id, authorization.url]);
          setPhotoUrls((current) => ({ ...current, [photo.id]: authorization.url }));
        }
        if (controller.signal.aborted) return;
        setPhotoUrls(Object.fromEntries(authorizedUrls));
        const nextExpiry = Math.min(...Object.values(photoAuthorizations.current)
          .map((authorization) => Date.parse(authorization.expiresAt)));
        if (Number.isFinite(nextExpiry)) {
          authorizationRefreshTimer = window.setTimeout(reload, Math.max(1_000, nextExpiry - Date.now() - 30_000));
        }
        if (offline.unlocked) {
          void (async () => {
            for (const [photoId, url] of authorizedUrls) {
              if (controller.signal.aborted) return;
              try {
                if (await offline.protectedObject(photoId)) continue;
                const response = await fetch(url, { redirect: "error", signal: controller.signal });
                const declared = Number(response.headers.get("content-length") ?? "0");
                if (!response.ok || (declared > 0 && declared > 134_217_728)) continue;
                const bytes = new Uint8Array(await response.arrayBuffer());
                if (bytes.byteLength <= 134_217_728) await offline.cacheProtectedObject(photoId, bytes);
              } catch { /* The protected preview can be retried on the next visit. */ }
            }
          })();
        }
      })
      .catch((caught) => {
        if (!controller.signal.aborted) {
          setError(caught instanceof Error ? caught.message : "Could not load boulders and photos");
        }
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => {
      controller.abort();
      if (authorizationRefreshTimer !== undefined) window.clearTimeout(authorizationRefreshTimer);
    };
  },[offline.online,placeId,reloadVersion,scopeId,refreshVersion,uploadedRevision,problemCharacteristicFilters]);

  useEffect(() => () => {
    for (const url of Object.values(photoUrls)) {
      if (url.startsWith("blob:")) URL.revokeObjectURL(url);
    }
  }, [photoUrls]);

  useEffect(() => {
    if (!offline.online || error) return;
    const hasPendingExport = media?.boulders.some((boulder) =>
      boulder.photos.some((photo) => {
        const latest = photo.drawing?.latestExport;
        if (photo.drawing?.state === "PENDING_PROVISION" ||
            (photo.drawing?.state === "ACTIVE" && !latest && photo.drawing.lines.some(line => line.state === "ACTIVE" && (!line.drawpileLayerId || line.renamePending)))) return true;
        return latest !== undefined && (
          ["QUEUED", "RUNNING", "VERIFYING"].includes(latest.state) ||
          (latest.state === "SUCCEEDED" && latest.publicationState !== "RECEIPTED")
        );
      }),
    );
    if (!hasPendingExport) return;
    const timer = window.setTimeout(reload, 2_000);
    return () => window.clearTimeout(timer);
  }, [media, reload, offline.online, error]);

  useEffect(()=>{
    if(!launch || launch.state!=="PREPARING")return;
    const timer=window.setTimeout(()=>{
      updatePreparingTab(launchTab.current,"Your problem is saved. Preparation is taking longer than expected. Return to RockDev and use Retry editor.");
      setLaunch(current=>current?{...current,state:"FAILED",message:"Your problem is saved. The drawing is taking longer than expected to prepare."}:undefined);
    },120_000);
    return ()=>window.clearTimeout(timer);
  },[launch?.documentId,launch?.lineId,launch?.state]);

  useEffect(()=>{
    if(!launch || launch.state!=="PREPARING")return;
    const drawing=media?.boulders.flatMap(b=>b.photos).find(photo=>photo.drawing?.id===launch.documentId)?.drawing;
    if(drawing?.state==="FAILED" || error){
      updatePreparingTab(launchTab.current,"Your problem is saved, but the editor could not be prepared. Return to RockDev and retry opening the editor.");
      setLaunch({...launch,state:"FAILED",message:error??"The drawing could not be prepared. Your problem is saved."});
      return;
    }
    const line=drawing?.lines.find(item=>item.id===launch.lineId);
    if(drawing?.state!=="ACTIVE" || !drawing.drawpileSessionUlid || !line?.drawpileLayerId || !drawpileClientOrigin)return;
    if(!launchTab.current || launchTab.current.closed){setLaunch({...launch,state:"BLOCKED"});return;}
    try {
      launchTab.current.location.replace(drawpileSessionUrl(drawpileClientOrigin,drawing.drawpileSessionUlid));
      launchTab.current=null;setLaunch(undefined);
    } catch {
      setLaunch({...launch,state:"FAILED",message:"Your problem is saved. Use Open topo editor to continue drawing."});
    }
  },[media,launch,error,drawpileClientOrigin]);

  useEffect(()=>()=>{if(launchTab.current&&!launchTab.current.closed)launchTab.current.close();},[placeId]);

  const retryEditor=()=>{
    if(!launch)return;
    if(launchTab.current&&!launchTab.current.closed)launchTab.current.close();
    launchTab.current=reserveTopoTab();
    setLaunch({documentId:launch.documentId,lineId:launch.lineId,state:"PREPARING"});setError(undefined);reload();
  };

  const submitDelete = async () => {
    if (!deleteTarget) return;
    const values = await deleteForm.validateFields();
    setBusy(true);
    setError(undefined);
    try {
      await deletePhoto(deleteTarget.id, values.reason);
      setDeleteTarget(undefined);
      deleteForm.resetFields();
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not delete photo");
    } finally {
      setBusy(false);
    }
  };

  const beginTopo = async (photo: RockdevPhotoRecord) => {
    setBusy(true);
    setError(undefined);
    try {
      await startTopo(photo.id, {
        expectedBackgroundPixelSha256: photo.canonicalPixelSha256,
      });
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not start topo document");
    } finally {
      setBusy(false);
    }
  };

  const lineRetry = useRef<{
    signature: string;
    metadataMutationId: string;
    characteristicMutationId: string;
    observedAt: string;
  } | undefined>(undefined);
  const lineSaving = useRef(false);
  const submitLine = async () => {
    if (!lineDocumentId || lineSaving.current) return;
    lineSaving.current = true;
    let values: LineFields;
    try { values = await lineForm.validateFields(); } catch { lineSaving.current = false; return; }
    const gradeValue = values.gradeValue?.trim();
    const desiredCharacteristics=problemCharacteristicMutations(values);
    const signature = JSON.stringify([lineDocumentId,editingLine?.id,editingLine?.metadataRevision,values]);
    if (lineRetry.current?.signature !== signature) lineRetry.current = {
      signature,
      metadataMutationId: crypto.randomUUID(),
      characteristicMutationId: crypto.randomUUID(),
      observedAt: new Date().toISOString(),
    };
    // Reserve under the click's user activation; do not wait for network/provisioning to open a tab.
    if(!editingLine){if(launchTab.current&&!launchTab.current.closed)launchTab.current.close();launchTab.current=reserveTopoTab();}
    setBusy(true);setError(undefined);setNotice(undefined);
    try {
      if(editingLine){
        const current=new Map(editingLine.characteristics
          .filter(value=>value.resolution==="DIRECT")
          .map(value=>{
            const mutation={key:value.key,valueSchemaVersion:value.valueSchemaVersion,
              value:value.value} as CharacteristicMutationValue;
            return [mutation.key,mutation] as const;
          }));
        const desired=new Map<CharacteristicMutationValue["key"],CharacteristicMutationValue>(
          desiredCharacteristics.map(value=>[value.key,value]),
        );
        const upsert=desiredCharacteristics.filter(value=>JSON.stringify(current.get(value.key))!==JSON.stringify(value));
        const remove=[...current.keys()].filter(key=>!desired.has(key));
        if(!offline.online){
          const workspace=offline.snapshot?.workspace,problem=offlineProblems.get(editingLine.id);
          if(workspace?.schemaVersion!==9||!problem||!offline.unlocked)
            throw new Error("Refresh and unlock a field-v5 workspace before editing problem characteristics offline");
          if(upsert.length===0&&remove.length===0)throw new Error("The offline characteristic edit does not change any recorded value");
          await offline.queueOperations([{kind:"PROBLEM_CHARACTERISTICS_PATCH",operationId:lineRetry.current.characteristicMutationId,
            problemId:editingLine.id,expectedRevision:problem.metadataRevision,observedAt:lineRetry.current.observedAt,upsert,remove}]);
          const reads=desiredCharacteristics.map(value=>({...value,resolution:"DIRECT" as const,
            sourceSubject:{kind:"PROBLEM" as const,subjectId:editingLine.id},observedAt:lineRetry.current!.observedAt})) as CharacteristicReadValue[];
          setMedia(existing=>existing?RockdevPlaceMediaResponseSchema.parse({...existing,boulders:existing.boulders.map(boulder=>({...boulder,
            photos:boulder.photos.map(photo=>photo.drawing?{...photo,drawing:{...photo.drawing,
              lines:photo.drawing.lines.map(line=>line.id===editingLine.id?{...line,characteristics:reads}:line)}}:photo)}))}):existing);
          setQueuedProblemIds(existing=>new Set(existing).add(editingLine.id));
          setNotice("Problem characteristics queued in the encrypted field-v5 workspace");
        }else{
          const metadataChanged=problemMetadataChanged(editingLine,values);
          let expectedCharacteristicRevision=editingLine.metadataRevision;
          if(metadataChanged){
            const saved=await updateTopoLine(editingLine.id,{
              mutationId:lineRetry.current.metadataMutationId,
              expectedRevision:editingLine.metadataRevision,
              problemName:values.problemName,
              gradeValue:gradeValue||null,
              description:values.description,
            });
            expectedCharacteristicRevision=saved.metadataRevision;
          }
          if(upsert.length>0||remove.length>0){
            await patchTopoCharacteristics(editingLine.id,{
              mutationId:lineRetry.current.characteristicMutationId,
              expectedRevision:expectedCharacteristicRevision,
              observedAt:lineRetry.current.observedAt,
              upsert,
              remove,
            });
          }
        }
      } else {
        const saved=await createTopoLine(lineDocumentId, {
          mutationId: lineRetry.current.metadataMutationId,problemName: values.problemName,
          ...(gradeValue ? { gradeSystem: "Font", gradeValue } : {}),description: values.description,
          observedAt:lineRetry.current.observedAt,characteristics:desiredCharacteristics,
        });
        setLaunch({documentId:lineDocumentId,lineId:saved.lineId,state:"PREPARING"});
      }
      setLineDocumentId(undefined);setEditingLine(undefined);lineRetry.current=undefined;lineForm.resetFields();
      if(offline.online)reload();
    } catch (caught) {
      if(!editingLine&&launchTab.current&&!launchTab.current.closed){launchTab.current.close();launchTab.current=null;}
      setMetadataConflict(caught instanceof RockdevMediaRequestError &&
        ["metadata_revision_conflict","revision_conflict"].includes(caught.code??""));
      setError(caught instanceof Error ? caught.message : "Could not save the problem");
    } finally {lineSaving.current=false;setBusy(false);}
  };

  const editProblem=(documentId:string,line:RockdevTopoLineRecord)=>{
    setMetadataConflict(false);setError(undefined);
    setEditingLine(line);setLineDocumentId(documentId);lineRetry.current=undefined;
    lineForm.setFieldsValue({problemName:line.problemName,gradeValue:line.gradeValue,description:line.description??"",
      landing:undefined,highball:false,highballHeightMetres:undefined,tideDependent:false,
      tideMaximumHeightMetres:undefined,tideReferenceStation:undefined,
      ...problemCharacteristicFields(line.characteristics)});
  };

  const loadLatestProblem = async () => {
    if (!editingLine || !lineDocumentId) return;
    setBusy(true);
    try {
      const latest = await loadPlaceMedia(placeId);
      const line = latest.boulders.flatMap(boulder => boulder.photos)
        .find(photo => photo.drawing?.id === lineDocumentId)?.drawing?.lines
        .find(item => item.id === editingLine.id);
      if (!line) throw new Error("This problem is no longer available. Close the form and reload the place.");
      setMedia(latest);
      editProblem(lineDocumentId, line);
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not load the latest saved details");
    } finally { setBusy(false); }
  };

  const requestExport = async (drawingDocumentId: string) => {
    setBusy(true);
    setError(undefined);
    try {
      await requestDrawingExport(drawingDocumentId);
      reload();
    } catch (caught) {
      setError(caught instanceof Error ? caught.message : "Could not request verified export");
    } finally {
      setBusy(false);
    }
  };

  const visibleBoulders = useMemo(() => {
    if (!media) return [];
    const query = mediaQuery.trim().toLocaleLowerCase();
    if (query === "") return media.boulders;
    return media.boulders.filter((boulder) =>
      [
        boulder.name,
        boulder.notes ?? "",
        boulder.source,
        ...boulder.photos.flatMap((photo) => [
          photo.source,
          photo.blobSha256,
          ...photo.drawing?.lines.flatMap((line) => [
            line.stableCode,
            line.problemName,
            line.label,
            line.gradeSystem ?? "",
            line.gradeValue ?? "",
          ]) ?? [],
        ]),
      ].some((value) => value.toLocaleLowerCase().includes(query)),
    );
  }, [media, mediaQuery]);

  if (loading && !media) return <Skeleton active />;

  return (
    <Space direction="vertical" size="middle" className="site-detail-stack">
      <Typography.Paragraph>1. Add a field photo. 2. Start a topo and name its climbing lines. 3. Draw each line in Drawpile. 4. Verify the export. The Catalog tab shows when the photo and topo are ready for review.</Typography.Paragraph>
      {notice?<Alert type="success" showIcon message={notice}/>:null}
      {error && !lineDocumentId ? <Alert type="error" showIcon message="Boulder media request failed" description={error} /> : null}
      {launch?<Alert showIcon type={launch.state==="FAILED"?"warning":"info"}
        message={launch.state==="PREPARING"?"Preparing your drawing…":launch.state==="BLOCKED"?"Your problem is saved. Open the topo editor to draw it.":"Editor preparation needs attention"}
        description={launch.message??(launch.state==="PREPARING"?"Drawpile will open in the new tab when your photo and layer are ready.":undefined)}
        action={launch.state!=="PREPARING"?<Button onClick={retryEditor}>Open topo editor</Button>:undefined}/>:null}
      {media && !media.acceptsNewBoulderMedia ? (
        <Alert type="warning" showIcon message="This busted location cannot accept new boulders, photos, or topo work." />
      ) : null}
      {!compact ? <Typography.Title level={4} className="media-panel-title">Boulders and topo drafts</Typography.Title> : null}
      {!compact && media && media.boulders.length > 1 ? (
        <Input
          allowClear
          prefix={<Search size={16} />}
          aria-label="Search boulders, photos, and topo lines"
          placeholder="Search boulders, digests, routes, or grades"
          value={mediaQuery}
          onChange={(event) => setMediaQuery(event.target.value)}
        />
      ) : null}
      <Space wrap align="start">
        <Select mode="multiple" aria-label="Filter problems by characteristics" placeholder="All problem characteristics"
          style={{minWidth:260}} value={problemFilterKeys} onChange={values=>setProblemFilterKeys(values)}
          options={[{value:"LANDING",label:"Landing recorded"},{value:"HIGHBALL",label:"Highball"},{value:"TIDE_DEPENDENT",label:"Tide dependent"}]}/>
        {problemFilterKeys.includes("LANDING")?<Select mode="multiple" aria-label="Accepted landing stars" placeholder="Any landing stars"
          style={{minWidth:220}} value={landingStars} onChange={values=>setLandingStars(values)} options={starOptions.map(option=>({...option}))}/>:null}
        {problemFilterKeys.includes("HIGHBALL")?<InputNumber<number> min={0.01} max={100} step={0.1} value={minimumHighballHeight??null}
          onChange={value=>setMinimumHighballHeight(value??undefined)} placeholder="Minimum known height" addonAfter="m"/>:null}
        {problemFilterKeys.includes("TIDE_DEPENDENT")?<InputNumber<number> min={0} max={20} step={0.1} value={usableTideHeight??null}
          onChange={value=>setUsableTideHeight(value??undefined)} placeholder="Usable at tide" addonAfter="m"/>:null}
      </Space>
      {!media || media.boulders.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No boulders have been accepted for this location." />
      ) : visibleBoulders.length === 0 ? (
        <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No boulders match this search." />
      ) : (
        <Collapse
          {...(compact || media.scopeKind === "BOULDER" ? { activeKey: visibleBoulders.map(boulder => boulder.id) } : {})}
          items={visibleBoulders.map((boulder) => ({
            key: boulder.id,
            label: (
              <Space wrap>
                <Mountain size={17} />
                <span>{boulder.name}</span>
                <Tag>{boulder.source === "DIRECT" ? "Web" : "Mergin"}</Tag>
                <Tag>{boulder.photos.length} photos</Tag>
              </Space>
            ),
            children: (
              <Space direction="vertical" size="middle" className="site-detail-stack">
                {boulder.notes ? <Typography.Paragraph>{boulder.notes}</Typography.Paragraph> : null}
                {mediaBoulderCharacteristics(boulder).length
                  ?<CharacteristicTags values={mediaBoulderCharacteristics(boulder)}/>:null}
                <BoulderPhotoUploads boulderId={boulder.id} canAdd={media.capabilities.canAddPhoto}
                  available={media.acceptsNewBoulderMedia} photos={boulder.photos} />
                {boulder.photos.length === 0 ? (
                  <Empty image={Empty.PRESENTED_IMAGE_SIMPLE} description="No photos yet. Add them now or return later." />
                ) : (
                  boulder.photos.map((photo) => (
                    <Card key={photo.id} size="small" className="photo-card">
                      <div className="photo-card-grid">
                        <div>
                          {photoUrls[photo.id] ? (
                            <Image
                              src={photoUrls[photo.id]!}
                              alt={`Protected boulder photo for ${boulder.name}`}
                              className="boulder-photo"
                              referrerPolicy="no-referrer"
                            />
                          ) : (
                            <Alert type="warning" message="Preview authorization unavailable"
                              action={<Button size="small" onClick={reload}>Retry</Button>} />
                          )}
                        </div>
                        <Space direction="vertical" className="site-detail-stack">
                          {photo.drawing?.lines.filter(line=>line.state==="ACTIVE"&&
                            matchesCharacteristicFilters(projectedLine(line).characteristics,problemCharacteristicFilters)).map(line=>{
                            const displayed=projectedLine(line);
                            const canEditOnline=offline.online&&media.capabilities.canDrawTopo&&!busy;
                            const canEditOffline=!offline.online&&offline.unlocked&&offlineProblems.has(line.id)&&
                              !queuedProblemIds.has(line.id)&&!busy;
                            return <TopoProblemDetails key={line.id} line={displayed}
                              onEdit={canEditOnline||canEditOffline?()=>editProblem(photo.drawing!.id,displayed):undefined}/>;
                          })}
                          <Space wrap>
                            <Tag>{photo.source === "DIRECT" ? "Web upload" : "Mergin intake"}</Tag>
                            <Tag color={photo.frozen ? "purple" : "green"}>
                              {photo.frozen ? "Background frozen" : "Uploader deletion available"}
                            </Tag>
                          </Space>
                          <Typography.Text type="secondary">
                            {photo.width} × {photo.height} · {photo.mimeType}
                          </Typography.Text>
                          <Typography.Text code copyable={{ text: photo.blobSha256 }}>
                            Bytes {photo.blobSha256.slice(0, 12)}…
                          </Typography.Text>
                          {photo.drawing ? (
                            <>
                              <Alert
                                type="info"
                                showIcon
                                message="Immutable background"
                                description="The photo is the locked bottom layer. Every draft line is provisioned as its own Drawpile layer."
                              />
                              <Space wrap>
                                {offline.online && media.capabilities.canDrawTopo && !photo.drawing.latestExport && ["PENDING_PROVISION", "ACTIVE"].includes(photo.drawing.state) ? (
                                  <Button icon={<PenLine size={16} />} disabled={busy || !drawpileClientOrigin || launch?.state==="PREPARING"} onClick={() => {setEditingLine(undefined);lineForm.resetFields();setLineDocumentId(photo.drawing!.id);}}>
                                    Add line layer
                                  </Button>
                                ) : null}
                                {offline.online && media.capabilities.canDrawTopo && photo.drawing.state === "ACTIVE" && !photo.drawing.latestExport && photo.drawing.drawpileSessionUlid && drawpileClientOrigin ? (
                                  <Button
                                    type="primary"
                                    icon={<ExternalLink size={16} />}
                                    href={drawpileSessionUrl(drawpileClientOrigin, photo.drawing.drawpileSessionUlid)}
                                    target="_blank"
                                    rel="noopener noreferrer"
                                    title="Opens the topo editor in a new tab"
                                  >
                                    Open topo editor
                                  </Button>
                                ) : null}
                                {offline.online && photo.drawing.canRequestExport ? (
                                  <Button
                                    icon={<FileCheck2 size={16} />}
                                    loading={busy}
                                    onClick={() => void requestExport(photo.drawing!.id)}
                                  >
                                    Verify export
                                  </Button>
                                ) : null}
                              </Space>
                              {photo.drawing.latestExport ? (
                                <Alert
                                  type={photo.drawing.latestExport.state === "FAILED" ? "error" :
                                    photo.drawing.latestExport.publicationState === "RECEIPTED" ? "success" : "info"}
                                  showIcon
                                  message={`Export ${photo.drawing.latestExport.state.toLowerCase()}`}
                                  description={photo.drawing.latestExport.failureCode
                                    ? `Verification stopped: ${photo.drawing.latestExport.failureCode}`
                                    : `Source publication: ${photo.drawing.latestExport.publicationState.toLowerCase().replace("_", " ")}`}
                                />
                              ) : null}
                              {photo.drawing.state === "FAILED" ? <Alert type="error" message="Topo setup failed" description="The photo is saved. Contact an administrator to recover this drawing." /> : null}
                              {photo.drawing.state === "PENDING_PROVISION" ? (
                                <Typography.Text type="secondary">
                                  Preparing the Drawpile session. Add route layers now; the editor opens in a new tab when ready.
                                </Typography.Text>
                              ) : null}
                              {photo.drawing.lines.length===0?<Typography.Text type="secondary">No problems yet. Add a line to start drawing.</Typography.Text>:null}
                            </>
                          ) : offline.online && photo.canStartTopo ? (
                            <Button
                              type="primary"
                              ghost
                              icon={<Layers3 size={16} />}
                              loading={busy}
                              onClick={() => void beginTopo(photo)}
                            >
                              Start topo
                            </Button>
                          ) : null}
                          {offline.online && photo.canDelete ? (
                            <Button danger icon={<Trash2 size={16} />} onClick={() => setDeleteTarget(photo)}>
                              Delete photo
                            </Button>
                          ) : null}
                          {photo.frozen && !media.capabilities.isAdmin ? (
                            <Typography.Text type="secondary">
                              Once topo work begins, only a Rockdev administrator can delete this photo.
                            </Typography.Text>
                          ) : null}
                        </Space>
                      </div>
                    </Card>
                  ))
                )}
              </Space>
            ),
          }))}
        />
      )}
      {drawpileConfigurationError ? (
        <Alert type="warning" showIcon message="Drawpile client unavailable" description={drawpileConfigurationError} />
      ) : null}

      <Modal
        title="Delete protected photo"
        open={deleteTarget !== undefined}
        okText="Delete photo"
        okButtonProps={{ danger: true }}
        confirmLoading={busy}
        onOk={() => void submitDelete()}
        onCancel={() => {
          setDeleteTarget(undefined);
          deleteForm.resetFields();
        }}
        destroyOnHidden
      >
        <Form<DeleteFields> form={deleteForm} layout="vertical">
          <Form.Item name="reason" label="Deletion reason" rules={[{ required: true, max: 2000, whitespace: true }]}>
            <Input.TextArea autoFocus rows={4} />
          </Form.Item>
        </Form>
      </Modal>

      <Modal
        title={editingLine?"Edit problem":"Add separate topo line layer"}
        open={lineDocumentId !== undefined}
        okText={editingLine?"Save changes":"Create line layer"}
        confirmLoading={busy}
        onOk={() => void submitLine()}
        onCancel={() => {
          if(busy)return;
          setLineDocumentId(undefined);setEditingLine(undefined);setMetadataConflict(false);setError(undefined);
          lineForm.resetFields();
        }}
        destroyOnHidden
      >
        <Alert
          type="info"
          showIcon
          message="One route, one layer"
          description="Each problem gets its own Drawpile layer, named from the problem name."
        />
        {error?<Alert type="error" showIcon message="Could not save the problem" description={error}/>:null}
        {metadataConflict ? <Alert type="warning" showIcon message="Your unsaved edits are still in this form."
          description="Loading the latest saved details will replace them. Review the current details, then make your changes again."
          action={<Button loading={busy} onClick={() => void loadLatestProblem()}>Load latest saved details</Button>} /> : null}
        <Form<LineFields> form={lineForm} layout="vertical" className="line-form">
        <TopoProblemFields metadataDisabled={!offline.online&&editingLine!==undefined}/>
        {!offline.online&&editingLine?<Alert type="info" showIcon message="Offline field edit"
          description="Problem identity, name, grade, and description stay immutable in the field file. This queues characteristics only."/>:null}
        </Form>
      </Modal>
    </Space>
  );
}

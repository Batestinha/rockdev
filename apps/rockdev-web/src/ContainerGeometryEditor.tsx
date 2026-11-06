import {useLanguage} from './language.js';
import {RockdevContainerGeometryPreviewRequestSchema,RockdevPlaceGeometryUpdateRequestSchema,RockdevRegionCreateV2RequestSchema,type RockdevContainerGeometryPreviewRequest,type RockdevGeometryPreviewV2,type RockdevCurrentMapCatalog,type RockdevPlaceGeometryUpdateRequest,type RockdevRegionCreateV2Request} from '@topomare/rockdev-contracts';
import {type RockdevPlaceBrowseEntry} from './current-places.js';
import {type RockdevPlaceV4} from './current-places.js';
import { Alert, Button, Collapse, Descriptions, Input, InputNumber, List, Segmented, Select, Space, Tag, Typography } from "antd";
import { useCallback, useEffect, useMemo, useState } from "react";
import {WorkspacePanel} from "./WorkspacePanel.js";
import type {WorkspaceMapEditing} from "./workspace-map-editing.js";
import { PlaceSearchResults } from "./PlaceSearchResults.js";
import { boundaryFootprint, type BoundaryCoordinate, type PlaceGeometryDraft } from "./place-geometry-map.js";
import { confirmContainer, createRegion, loadPlaceDetail, previewContainer, updatePlaceGeometry } from "./place-api.js";
import {footprintParts,footprintRing,editFootprintRing} from '@topomare/rockexplorer/climbing/boundary-edit';
import {geometryCoordinates} from '@topomare/rockexplorer/map/map-hits';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';

type Container = Exclude<RockdevPlaceV4,{kind:"BOULDER"}>;
export type ContainerGeometryIntent = {mode:"REGION";initialPoint?:BoundaryCoordinate} |
  {mode:"CREATE";kind:"AREA"|"SECTOR";parent:Container} | {mode:"EDIT";place:Container};
type Prepared = {mode:"REGION";body:RockdevRegionCreateV2Request} |
  {mode:"CREATE";body:RockdevContainerGeometryPreviewRequest;confirmationMutationId:string} |
  {mode:"EDIT";placeId:string;body:RockdevPlaceGeometryUpdateRequest;transport:"DIRECT"|"MERGIN_COMMAND"};

function PreviewMembers({preview}:{preview:RockdevGeometryPreviewV2}) {
  const {t,tm}=useLanguage();
  const [page,setPage]=useState(0),[names,setNames]=useState(new Map<string,{name:string;kind:string;changed:boolean}>());
  const [error,setError]=useState<string>();
  const members=preview.childRevisionBindings.slice(page*10,page*10+10);
  useEffect(()=>{
    const controller=new AbortController();setNames(new Map());setError(undefined);
    void Promise.all(preview.childRevisionBindings.slice(page*10,page*10+10).map(async binding=>{
      const detail=await loadPlaceDetail(binding.placeId,controller.signal);
      return [binding.placeId,{name:detail.place.name,kind:detail.place.kind,changed:detail.place.aggregateRevision!==binding.aggregateRevision||detail.place.geometryRevision!==binding.geometryRevision}] as const;
    })).then(rows=>{if(!controller.signal.aborted)setNames(new Map(rows));})
      .catch(caught=>{if(!controller.signal.aborted)setError(caught instanceof Error?caught.message:"Could not load member names");});
    return()=>controller.abort();
  },[page,preview]);
  return <Space direction="vertical" style={{width:"100%"}}>
    {error?<Alert type="warning" message={t("Could not refresh member names")} description={tm(error)}/>:null}
    {[...names.values()].some(row=>row.changed)?<Alert type="warning" message={t("A member changed after this preview. Generate a new preview before confirming.")}/>:null}
    <List size="small" dataSource={members} renderItem={binding=><List.Item>
      <Space direction="vertical" size={0}><Typography.Text>{names.get(binding.placeId)?.name??binding.placeId}</Typography.Text>
        <Space><Tag>{preview.directSiblingSubtreeIds.includes(binding.placeId) ? t("Move this subtree") : t("Included Boulder")}</Tag>
          {names.get(binding.placeId)?.changed?<Tag color="orange">{t("Changed")}</Tag>:null}</Space></Space>
    </List.Item>}/>
    <Space><Button disabled={page===0} onClick={()=>setPage(value=>value-1)}>{t("Previous members")}</Button>
      <Button disabled={(page+1)*10>=preview.childRevisionBindings.length} onClick={()=>setPage(value=>value+1)}>{t("Next members")}</Button></Space>
  </Space>;
}

export type GeometryDraft={name:string;basis:"PROVISIONAL"|"KNOWN_BOULDERS";vertices:BoundaryCoordinate[];reason:string;label:{longitude:number|null;latitude:number|null};
  footprint?:NonNullable<ClimbingRecord['spatial']['footprint']>;part?:number;ring?:number};
export function ContainerGeometryEditor({intent,open,online,onMapChange,onClose,onDone,initialDraft,onDraft}: {
  initialDraft?:GeometryDraft|undefined;onDraft?:((draft:GeometryDraft)=>void)|undefined;
  intent:ContainerGeometryIntent;open:boolean;online:boolean;onMapChange:(state:WorkspaceMapEditing|undefined)=>void;
  onClose:()=>void;
  onDone:(result?:{notice:string;place?:RockdevPlaceV4})=>void;
}) {
  const {t,tm}=useLanguage();
  const context=intent.mode==="EDIT"?intent.place:intent.mode==="CREATE"?intent.parent:undefined;
  const [name,setName]=useState(initialDraft?.name??(intent.mode==="EDIT"?intent.place.name:""));
  const [basis,setBasis]=useState<"PROVISIONAL"|"KNOWN_BOULDERS">(initialDraft?.basis??"KNOWN_BOULDERS");
  const [baseFootprint,setBaseFootprint]=useState(initialDraft?.footprint??(intent.mode==='EDIT'?intent.place.footprint:null));
  const [part,setPart]=useState(initialDraft?.part??0),[ring,setRing]=useState(initialDraft?.ring??0);
  const [vertices,setVertices]=useState<BoundaryCoordinate[]>(initialDraft?.vertices??footprintRing(baseFootprint,part,ring));
  const currentFootprint=useMemo(()=>{try{return editFootprintRing(baseFootprint,vertices,part,ring);}catch{return undefined;}},[baseFootprint,vertices,part,ring]);
  const initialPoint=intent.mode==="REGION"?intent.initialPoint:context?.labelPoint?.coordinates;
  const [labelFields,setLabelFields]=useState<{longitude:number|null;latitude:number|null}>(initialDraft?.label??{longitude:initialPoint?.[0]??null,latitude:initialPoint?.[1]??null});
  const labelPoint=useMemo<BoundaryCoordinate|undefined>(()=>labelFields.longitude!==null&&labelFields.latitude!==null?[labelFields.longitude,labelFields.latitude]:undefined,[labelFields]);
  const setLabelPoint=(point:BoundaryCoordinate)=>setLabelFields({longitude:point[0],latitude:point[1]});
  const [tool,setTool]=useState<"ADD"|"MOVE"|"LABEL"|"PAN">("ADD");
  const [selectedVertex,setSelectedVertex]=useState<number>();
  const [seeds,setSeeds]=useState<RockdevPlaceBrowseEntry[]>([]),[query,setQuery]=useState("");
  const [reason,setReason]=useState(initialDraft?.reason??"");
  useEffect(()=>{onDraft?.({name,basis,vertices,reason,label:labelFields,part,ring,...(currentFootprint??baseFootprint?{footprint:(currentFootprint??baseFootprint)!}:{})});},[name,basis,vertices,reason,labelFields,part,ring,currentFootprint,baseFootprint,onDraft]);
  const [editBase,setEditBase]=useState(intent.mode==="EDIT"?intent.place:undefined),[latestPlace,setLatestPlace]=useState<Container>();
  const [prepared,setPrepared]=useState<Prepared>(),[preview,setPreview]=useState<RockdevGeometryPreviewV2>();
  const [busy,setBusy]=useState(false),[attempted,setAttempted]=useState(false),[canRevise,setCanRevise]=useState(true);
  const [error,setError]=useState<string>();
  const [frameKey,setFrameKey]=useState(Date.now());
  const [,setClock]=useState(0);
  useEffect(()=>{if(!open||!preview)return;const timer=setInterval(()=>setClock(value=>value+1),30_000);return()=>clearInterval(timer);},[open,preview]);

  const draft=useMemo<PlaceGeometryDraft>(()=>({
    vertices:preview?preview.computedFootprint.coordinates[0]!.slice(0,-1):intent.mode==="CREATE"&&basis==="KNOWN_BOULDERS"?[]:vertices,
    ...(preview?{labelPoint:preview.computedLabelPoint.coordinates}:labelPoint?{labelPoint}:{}),
    ...(selectedVertex!==undefined?{selectedVertex}:{}),
    seeds:seeds.flatMap(seed=>seed.location?[{placeId:seed.placeId,name:seed.name,location:seed.location.coordinates}]:[]),
    ...(!preview&&currentFootprint?{footprint:currentFootprint}:{}),
  }),[vertices,labelPoint,preview,selectedVertex,seeds,intent.mode,basis,currentFootprint]);
  const frame=useMemo(()=>({key:frameKey,coordinates:draft.footprint?geometryCoordinates(draft.footprint):draft.vertices.length?draft.vertices:context?.footprint?geometryCoordinates(context.footprint):(draft.labelPoint?[draft.labelPoint]:[])}),[frameKey,draft,context]);
  const drawing=!prepared&&(intent.mode!=="CREATE"||basis==="PROVISIONAL");
  const expired=preview!==undefined&&Date.parse(preview.expiresAt)<=Date.now();
  const kind=intent.mode==="REGION"?"Region":intent.mode==="EDIT"?intent.place.kind.toLowerCase():intent.kind.toLowerCase();

  const prepare=async()=>{
    if(busy)return;setBusy(true);setError(undefined);
    try {
      if(!online)throw new Error("Connect to review a boundary. The current field queue supports point-based place creation.");
      let next=prepared;
      if(!next){
        const mutationId=crypto.randomUUID();
        if(intent.mode==="CREATE"){
          const parent=await loadPlaceDetail(intent.parent.placeId);
          const body=RockdevContainerGeometryPreviewRequestSchema.parse({mutationId,parentPlaceId:intent.parent.placeId,
            expectedParentAggregateRevision:parent.place.aggregateRevision,kind:intent.kind,name,
            basis:basis==="KNOWN_BOULDERS"?{mode:basis,boulderPlaceIds:seeds.map(seed=>seed.placeId)}
              :{mode:basis,labelPoint:labelPoint?{type:"Point",coordinates:labelPoint}:undefined,footprint:boundaryFootprint(vertices)}});
          next={mode:"CREATE",body,confirmationMutationId:crypto.randomUUID()};
        }else{
          if(!labelPoint)throw new Error("Set the label point on the map");
          const geometry={footprint:intent.mode==='EDIT'?editFootprintRing(baseFootprint,vertices,part,ring):boundaryFootprint(vertices),labelPoint:{type:"Point" as const,coordinates:labelPoint}};
          if(intent.mode==="REGION")next={mode:"REGION",body:RockdevRegionCreateV2RequestSchema.parse({mutationId,name,...geometry})};
          else {
            const detail=await loadPlaceDetail(intent.place.placeId),capability=detail.capabilities.geometry;
            if(detail.place.kind==="BOULDER")throw new Error("This place is not a container");
            if(capability.transport==="BLOCKED")throw new Error(`Boundary editing is unavailable: ${capability.reason.replaceAll("_"," ")}. Refresh the place before reviewing again.`);
            if(capability.transport==="OFFLINE_SYNC_V3")throw new Error("Boundary editing requires a current online connection");
            if(detail.place.geometryRevision!==editBase?.geometryRevision){
              setLatestPlace(detail.place);throw new Error("The boundary changed while this draft was open. Load its current geometry before starting another review.");
            }
            setLatestPlace(undefined);
            next={mode:"EDIT",placeId:intent.place.placeId,transport:capability.transport,
              body:RockdevPlaceGeometryUpdateRequestSchema.parse({mutationId,...geometry,reason,
                expectedAggregateRevision:detail.place.aggregateRevision,expectedGeometryRevision:detail.place.geometryRevision,
                ...(capability.transport==="MERGIN_COMMAND"?{expectedSourceProjectVersion:capability.expectedSourceProjectVersion}:{})})};
          }
        }
        setPrepared(next);
      }
      if(next.mode==="CREATE"){setPreview(await previewContainer(next.body));setFrameKey(value=>value+1);}
      setAttempted(false);setCanRevise(true);
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not prepare this boundary");}
    finally{setBusy(false);}
  };

  const submit=async()=>{
    if(!prepared||busy)return;setBusy(true);setError(undefined);
    try{
      if(!online)throw new Error("Connect to save this reviewed boundary. Its request is retained.");
      if(prepared.mode==="CREATE"&&!preview)throw new Error("Load the retained preview before confirming");
      if(prepared.mode==="CREATE"&&expired&&!attempted)throw Object.assign(new Error("This preview expired. Edit and generate a new preview."),{status:409});
      setAttempted(true);setCanRevise(false);
      if(prepared.mode==="EDIT"){
        const result=await updatePlaceGeometry(prepared.placeId,prepared.body);
        onDone("command" in result?{notice:`Boundary change sent to Mergin (${result.command.status}). Progress appears under Mergin changes.`}
          :{place:result.place,notice:result.replayed?"The saved boundary change was recovered.":"Place boundary updated."});
      }else if(prepared.mode==="REGION"){
        const result=await createRegion(prepared.body);onDone({place:result.place,notice:result.replayed?"The previously created Region was recovered.":"Region created with its reviewed boundary."});
      }else{
        const result=await confirmContainer({mutationId:prepared.confirmationMutationId,previewId:preview!.previewId,requestSha256:preview!.requestSha256});
        if(result.place.kind!==prepared.body.kind||result.place.parentPlaceId!==prepared.body.parentPlaceId||result.place.name!==prepared.body.name)throw new Error("Creation acknowledgement does not match the reviewed hierarchy change");
        onDone({place:result.place,notice:result.replayed?"The confirmed hierarchy change was recovered.":"Place created and its reviewed hierarchy changes applied."});
      }
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not save the boundary");setCanRevise([400,401,403,404,409,422].includes((caught as {status?:number}).status??0));}
    finally{setBusy(false);}
  };

  const pick=useCallback((longitude:number,latitude:number)=>{
    if(!drawing||busy)return;const point:BoundaryCoordinate=[longitude,latitude];
    if(tool==="LABEL")setLabelPoint(point);
    else if(tool==="MOVE"&&selectedVertex!==undefined)setVertices(rows=>rows.map((row,index)=>index===selectedVertex?point:row));
    else if(tool==="ADD")setVertices(rows=>rows.length<19_999?[...rows,point]:rows);
  },[drawing,busy,tool,selectedVertex]);
  useEffect(()=>{onMapChange(open?{coordinatePicking:drawing&&tool!=="PAN"&&!busy,onCoordinatePick:pick,geometryDraft:draft,geometryFrame:frame}:undefined);
    return()=>onMapChange(undefined);},[open,drawing,tool,busy,pick,draft,frame,onMapChange]);

  return <WorkspacePanel title={intent.mode==="EDIT" ? t("Edit {value1} boundary", {value1: name}) : t("Create {value1} with a boundary", {value1: kind})} open={open} onClose={()=>{if(!busy)onClose();}}>
    <Space direction="vertical" size="middle" style={{width:"100%"}}>
      {error?<Alert type="error" message={tm(error)}/>:null}
      {latestPlace&&!prepared?<Button onClick={()=>{
        setEditBase(latestPlace);setBaseFootprint(latestPlace.footprint);setPart(0);setRing(0);setVertices(footprintRing(latestPlace.footprint));setLabelFields({longitude:latestPlace.labelPoint?.coordinates[0]??null,latitude:latestPlace.labelPoint?.coordinates[1]??null});
        setName(latestPlace.name);setSelectedVertex(undefined);setLatestPlace(undefined);setError(undefined);setFrameKey(value=>value+1);
      }}>{t("Load current boundary and replace this draft")}</Button>:null}
      {intent.mode==="CREATE"?<Typography.Text>{t("Parent: {value1} · {value2}", {value1: intent.parent.name, value2: intent.parent.kind})}</Typography.Text>:null}
      {intent.mode!=="EDIT"?<Input aria-label={t("New place name")} placeholder={t("{value1} name", {value1: kind})} maxLength={240} value={name} disabled={!!prepared||busy} onChange={event=>setName(event.target.value)}/>:null}
      {intent.mode==="CREATE"?<Segmented options={[{value:"KNOWN_BOULDERS",label:t("From known Boulders")},{value:"PROVISIONAL",label:t("Draw provisional boundary")}]}
        value={basis} disabled={!!prepared||busy} onChange={value=>setBasis(value as typeof basis)}/>:null}
      {!prepared&&intent.mode==="CREATE"&&basis==="KNOWN_BOULDERS"?<>
        <Alert type="info" message={t("Review the complete group before creating the place")} description={t("The preview includes nearby connected Boulders and may move their sibling subtrees into the new place.")}/>
        <Select mode="multiple" aria-label={t("Selected Boulders")} placeholder={t("Choose Boulders below")} maxTagCount={6} style={{width:"100%"}}
          value={seeds.map(seed=>seed.placeId)} options={seeds.map(seed=>({value:seed.placeId,label:seed.name}))} onChange={ids=>setSeeds(rows=>rows.filter(row=>ids.includes(row.placeId)))}/>
        <Input allowClear aria-label={t("Search Boulders for boundary")} placeholder={t("Search Boulders within this parent")} maxLength={240} value={query} onChange={event=>setQuery(event.target.value)}/>
        <div style={{maxHeight:300,overflowY:"auto",width:"100%"}}><PlaceSearchResults q={query} kind="BOULDER" lifecycle={undefined}
          ancestorPlaceId={intent.parent.placeId} includeArchived={false} online={online} offlinePlaces={undefined} refreshVersion={0} limit={25}
          description={t("Select located Boulders to seed the group. The preview shows its full extent and hierarchy changes.")}
          onSelectPlace={(_,entry)=>{
            if(!entry.location){setError("Only located Boulders can define a boundary");return;}
            if(seeds.some(seed=>seed.placeId===entry.placeId))return;
            if(seeds.length>=5000){setError("A preview can start from at most 5,000 Boulders");return;}
            setSeeds(rows=>[...rows,entry]);setError(undefined);
          }}/></div>
      </>:null}
      {drawing?<>
        {footprintParts(baseFootprint).flat().length>1?<Select aria-label={t('Boundary section')} value={`${part}:${ring}`} disabled={busy||!currentFootprint}
          options={footprintParts(baseFootprint).flatMap((rings,p)=>rings.map((_,r)=>({value:`${p}:${r}`,label:r===0?t('Section {value1}',{value1:p+1}):t('Section {value1} · hole {value2}',{value1:p+1,value2:r})})))}
          onChange={value=>{if(!currentFootprint)return;const [p,r]=value.split(':').map(Number);setBaseFootprint(currentFootprint);setPart(p!);setRing(r!);
            setVertices(footprintRing(currentFootprint,p!,r!));setSelectedVertex(undefined);setFrameKey(value=>value+1);}}/>:null}
        <Typography.Text>{t("Click to add vertices, choose a vertex to move, or place the purple label point. The label must lie inside the boundary.")}</Typography.Text>
        <Space wrap><Segmented value={tool} disabled={busy} options={[{value:"ADD",label:t("Add vertices")},{value:"MOVE",label:t("Move vertex")},{value:"LABEL",label:t("Set label point")},{value:"PAN",label:t("Pan map")}]} onChange={value=>setTool(value as typeof tool)}/>
          <Button disabled={!vertices.length||busy} onClick={()=>{setVertices(rows=>rows.slice(0,-1));setSelectedVertex(undefined);}}>{t("Remove last vertex")}</Button>
          <Button disabled={!vertices.length||busy} onClick={()=>{setVertices([]);setSelectedVertex(undefined);}}>{t("Clear boundary")}</Button></Space>
        <Space wrap><Select aria-label={t("Boundary vertex")} placeholder={t("Select a vertex")} value={selectedVertex} style={{minWidth:180}} disabled={busy}
          options={vertices.map((point,index)=>({value:index,label:t("Vertex {value1}: {value2}, {value3}", {value1: index+1, value2: point[1].toFixed(6), value3: point[0].toFixed(6)})}))}
          onChange={index=>{setSelectedVertex(index);setTool("MOVE");}}/>
          <Button disabled={selectedVertex===undefined||busy} onClick={()=>{setVertices(rows=>rows.filter((_,index)=>index!==selectedVertex));setSelectedVertex(undefined);}}>{t("Remove selected vertex")}</Button>
          <Typography.Text>{t("{value1} vertices", {value1: vertices.length})}</Typography.Text></Space>
        <Space wrap><label>{t("Label latitude")}<InputNumber aria-label={t("Boundary label latitude")} min={-90} max={90} value={labelFields.latitude} disabled={busy}
          onChange={value=>setLabelFields(fields=>({...fields,latitude:value}))}/></label>
          <label>{t("Label longitude")}<InputNumber aria-label={t("Boundary label longitude")} min={-180} max={180} value={labelFields.longitude} disabled={busy}
            onChange={value=>setLabelFields(fields=>({...fields,longitude:value}))}/></label></Space>
      </>:null}
      <Button size="small" onClick={()=>setFrameKey(value=>value+1)}>{t("Fit boundary on map")}</Button>
      {intent.mode==="EDIT"?<Input.TextArea aria-label={t("Boundary change reason")} placeholder={t("Why is the boundary changing?")} maxLength={2000} value={reason} disabled={!!prepared||busy} onChange={event=>setReason(event.target.value)}/>:null}
      {preview?<>
        <Descriptions size="small" column={1} items={[
          {key:"members",label:t("Included members"),children:preview.childRevisionBindings.length},
          {key:"subtrees",label:t("Sibling subtrees to move"),children:preview.directSiblingSubtreeIds.length},
          {key:"expires",label:t("Preview valid until"),children:new Date(preview.expiresAt).toLocaleString()},
        ]}/>
        {preview.childRevisionBindings.length?<Collapse items={[{key:"members",label:t("Inspect affected members"),children:<PreviewMembers key={preview.previewId} preview={preview}/>}]}/>:null}
        {expired&&!attempted?<Alert type="warning" message={t("This preview expired. Edit and generate a new preview.")}/>:null}
      </>:null}
      {prepared?.mode==="EDIT"?<Typography.Text>{prepared.transport==="MERGIN_COMMAND" ? t("Mergin will publish and reconcile this boundary before it appears in Rockdev.") : t("Saving updates the curated boundary. It must cover every active located descendant Boulder.")}</Typography.Text>:null}
      {prepared?.mode==="REGION"?<Typography.Text>{t("Confirm the name, boundary and label point to create this Region.")}</Typography.Text>:null}
      {attempted&&!canRevise?<Alert type="info" message={t("Retry keeps the exact reviewed request. Close this panel to retain it in the draft notice.")}/>:null}
      <Space wrap>
        {!attempted?<Button disabled={busy} onClick={()=>onDone()}>{t("Discard draft")}</Button>:null}
        {!prepared||prepared.mode==="CREATE"&&!preview?<Button type="primary" loading={busy} disabled={!online} onClick={()=>void prepare()}>{prepared ? t("Retry preview") : intent.mode==="CREATE" ? t("Preview hierarchy change") : t("Review boundary")}</Button>
          :<Button type="primary" loading={busy} disabled={!online||expired&&!attempted} onClick={()=>void submit()}>{attempted ? t("Retry reviewed change") : prepared.mode==="CREATE" ? t("Confirm hierarchy change") : prepared.mode==="REGION" ? t("Create reviewed Region") : t("Save reviewed boundary")}</Button>}
        {prepared?<Button disabled={busy||!canRevise} onClick={()=>{setPrepared(undefined);setPreview(undefined);setAttempted(false);setError(undefined);}}>{t("Edit and review again")}</Button>:null}
      </Space>
    </Space>
  </WorkspacePanel>;
}

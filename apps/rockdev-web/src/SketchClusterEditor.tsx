import {useLanguage} from './language.js';
import {WorkspacePanel} from "./WorkspacePanel.js";
import type {WorkspaceMapEditing} from "./workspace-map-editing.js";
import {RockdevBoulderPositionRequestSchema} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4,RockdevPlaceV5} from './current-places.js';
import {Alert,Button,Descriptions,Input,InputNumber,Slider,Space,Typography} from "antd";
import {RotateCcw} from "lucide-react";
import {useCallback,useEffect,useMemo,useState} from "react";
import {loadPlaceDetail,loadPlaceTreeChildren,positionBoulder} from "./place-api.js";
import {useRockdevOffline} from "./RockdevOfflineContext.js";
import {IDENTITY_SKETCH_TRANSFORM,SKETCH_SCALE_RANGE,type SketchClusterPoint,type SketchClusterTransform,clampSketchScale,transformCluster,transformedHandle,translationFromHandle,translationMetres} from "./sketchCluster.js";

export type SketchBoulder=Extract<RockdevPlaceV5,{kind:"BOULDER"}>;
/** A container's sketch-placed boulders: the cluster the human moves as one body. */
export type SketchClusterIntent={parentPlaceId:string;parentName:string|undefined;boulders:SketchBoulder[]};
/** Hierarchy places are typed as v4 but decoded with the v5 codec, so the sketch flag is present at runtime. */
export function isSketchBoulder(place:RockdevPlaceV4|RockdevPlaceV5):place is SketchBoulder{return place.kind==="BOULDER"&&'sketch' in place&&place.sketch===true&&Boolean(place.location);}

const BLOCKED_EXPLANATIONS:Record<string,string>={
  relocation_requires_curator:"A curator must relocate a Boulder that already has a position.",
  permission_denied:"Your current access does not permit Boulder positioning.",
  command_pending:"This Boulder already has a pending Mergin change. Wait for reconciliation and refresh.",
  blocked_ancestor:"This Boulder is inside a place that does not currently allow position changes.",
  mergin_source_unavailable:"The current Mergin source is unavailable. Refresh after its connection is restored.",
  command_workflows_unavailable:"Mergin changes are not enabled yet.",
};
/** Monotone-chain convex hull of the preview positions, closed, for the cluster outline. */
function hull(points:[number,number][]):[number,number][]{
  if(points.length<3)return [];
  const sorted=[...points].sort((a,b)=>a[0]-b[0]||a[1]-b[1]);
  const cross=(o:[number,number],a:[number,number],b:[number,number])=>(a[0]-o[0])*(b[1]-o[1])-(a[1]-o[1])*(b[0]-o[0]);
  const lower:[number,number][]=[],upper:[number,number][]=[];
  for(const p of sorted){while(lower.length>=2&&cross(lower[lower.length-2]!,lower[lower.length-1]!,p)<=0)lower.pop();lower.push(p);}
  for(const p of [...sorted].reverse()){while(upper.length>=2&&cross(upper[upper.length-2]!,upper[upper.length-1]!,p)<=0)upper.pop();upper.push(p);}
  const ring=[...lower.slice(0,-1),...upper.slice(0,-1)];return ring.length>=3?[...ring,ring[0]!]:[];
}

export function SketchClusterEditor({cluster,open,onMapChange,onClose,onDone}:{
  cluster:SketchClusterIntent;open:boolean;onMapChange:(state:WorkspaceMapEditing|undefined)=>void;
  onClose:()=>void;onDone:(notice?:string)=>void;
}){
  const {t,tm}=useLanguage();
  const offline=useRockdevOffline();
  const [boulders,setBoulders]=useState<SketchBoulder[]>(cluster.boulders);
  const [loadingChildren,setLoadingChildren]=useState(false);
  const [transform,setTransform]=useState<SketchClusterTransform>(IDENTITY_SKETCH_TRANSFORM);
  const [reason,setReason]=useState(()=>t("Sketch cluster placed by hand"));
  const [busy,setBusy]=useState(false);
  const [error,setError]=useState<string>();
  const [saved,setSaved]=useState<ReadonlySet<string>>(new Set());
  // Online, the whole sibling list comes from the server: the map context only holds what the viewport loaded.
  useEffect(()=>{
    if(!offline.online)return;
    const abort=new AbortController();setLoadingChildren(true);
    loadPlaceTreeChildren(cluster.parentPlaceId,false,abort.signal).then(children=>{
      if(abort.signal.aborted)return;
      const merged=new Map(cluster.boulders.map(place=>[place.placeId,place]));
      for(const child of children)if(isSketchBoulder(child))merged.set(child.placeId,child);
      setBoulders([...merged.values()]);
    }).catch(caught=>{if(!abort.signal.aborted)setError(caught instanceof Error?caught.message:"Could not load the sketch cluster");})
      .finally(()=>{if(!abort.signal.aborted)setLoadingChildren(false);});
    return()=>abort.abort();
  },[cluster,offline.online]);
  const pending=useMemo(()=>boulders.filter(place=>!saved.has(place.placeId)),[boulders,saved]);
  const points=useMemo<SketchClusterPoint[]>(()=>pending.flatMap(place=>place.location?[{placeId:place.placeId,coordinate:[place.location.coordinates[0],place.location.coordinates[1]] as [number,number]}]:[]),[pending]);
  const previews=useMemo(()=>points.length?transformCluster(points,transform):[],[points,transform]);
  const handle=useMemo(()=>points.length?transformedHandle(points,transform):undefined,[points,transform]);
  const drag=useCallback((coordinate:[number,number])=>{if(!points.length||busy)return;setTransform(current=>({...current,...translationFromHandle(points,coordinate)}));},[points,busy]);
  const names=useMemo(()=>new Map(pending.map(place=>[place.placeId,place.name])),[pending]);
  const draft=useMemo<WorkspaceMapEditing|undefined>(()=>{
    if(!handle)return undefined;
    const byId=new Map(points.map(point=>[point.placeId,point.coordinate]));
    const features:GeoJSON.Feature[]=previews.flatMap(preview=>{const from=byId.get(preview.placeId)!;return [
      {type:"Feature",properties:{kind:"shift"},geometry:{type:"LineString",coordinates:[from,preview.coordinate]}},
      {type:"Feature",properties:{kind:"origin"},geometry:{type:"Point",coordinates:from}},
      {type:"Feature",properties:{kind:"preview",name:names.get(preview.placeId)??""},geometry:{type:"Point",coordinates:preview.coordinate}}];});
    const outline=hull(previews.map(preview=>preview.coordinate));
    if(outline.length)features.push({type:"Feature",properties:{kind:"hull"},geometry:{type:"LineString",coordinates:outline}});
    return {coordinatePicking:false,onCoordinatePick:()=>{},sketchDraft:{data:{type:"FeatureCollection",features},handle,label:t("Drag to move the sketch cluster"),onDrag:drag}};
  },[handle,points,previews,names,drag,t]);
  useEffect(()=>{onMapChange(open?draft:undefined);return()=>onMapChange(undefined);},[open,draft,onMapChange]);

  const submit=async()=>{
    if(busy)return;
    setBusy(true);setError(undefined);
    const trimmed=reason.trim();
    try{
      if(!trimmed)throw new Error("Enter a reason for this correction");
      if(points.length<2)throw new Error("A sketch cluster needs at least two sketch-placed Boulders");
      const observedAt=new Date().toISOString();
      const targets=previews.map(preview=>({boulder:pending.find(place=>place.placeId===preview.placeId)!,coordinate:preview.coordinate}));
      if(offline.online){
        // Review every Boulder first, exactly as the single-position editor does, so a blocked one stops the batch before any move.
        const reviewed=[];
        for(const {boulder,coordinate} of targets){
          const detail=await loadPlaceDetail(boulder.placeId);
          const capability=detail.capabilities.position;
          if(detail.place.kind!=="BOULDER")throw new Error(`${boulder.name}: this place is no longer a Boulder`);
          if(capability.transport==="BLOCKED")throw new Error(`${boulder.name}: ${tm(BLOCKED_EXPLANATIONS[capability.reason]??"Boulder positioning is unavailable. Refresh this place to see its current state.")}`);
          if(capability.transport==="OFFLINE_SYNC_V3")throw new Error("Reconnect before positioning this Boulder");
          reviewed.push({boulder,request:RockdevBoulderPositionRequestSchema.parse({mutationId:crypto.randomUUID(),
            expectedAggregateRevision:detail.place.aggregateRevision,expectedGeometryRevision:detail.place.geometryRevision,
            location:{type:"Point",coordinates:coordinate},positionSource:"MANUAL",observedAt,reason:trimmed,
            ...(capability.transport==="MERGIN_COMMAND"?{expectedSourceProjectVersion:capability.expectedSourceProjectVersion}:{})})});
        }
        let commands=0;const done=new Set(saved);
        for(const {boulder,request} of reviewed){
          try{const result=await positionBoulder(boulder.placeId,request);if("command" in result)commands+=1;done.add(boulder.placeId);}
          catch(caught){setSaved(done);throw new Error(`${boulder.name}: ${caught instanceof Error?tm(caught.message):t("Could not save this position")} (${t("{value1} of {value2} saved; the remaining Boulders keep the preview",{value1:done.size,value2:boulders.length})})`);}
        }
        onDone(commands?t("Sketch cluster placed: {value1} Boulder positions saved, {value2} sent to Mergin.",{value1:done.size-commands,value2:commands})
          :t("Sketch cluster placed: {value1} Boulder positions updated.",{value1:done.size}));
      }else{
        await offline.queueOperations(targets.map(({boulder,coordinate})=>({kind:"BOULDER_POSITION" as const,operationId:crypto.randomUUID(),placeId:boulder.placeId,
          expectedAggregateRevision:boulder.aggregateRevision,expectedGeometryRevision:boulder.geometryRevision,
          location:{type:"Point" as const,coordinates:coordinate},positionSource:"MANUAL" as const,observedAt,reason:trimmed})));
        onDone(t("Sketch cluster placed: {value1} Boulder positions saved on this device.",{value1:targets.length}));
      }
    }catch(caught){setError(caught instanceof Error?caught.message:"Could not save this correction");}
    finally{setBusy(false);}
  };
  const changed=transform.east!==0||transform.north!==0||transform.rotationDegrees!==0||transform.scale!==1;
  return <WorkspacePanel title={t("Correct sketch placement")} open={open} onClose={()=>{if(!busy)onClose();}}>
    <Space direction="vertical" size="middle" style={{width:"100%"}}>
      {error?<Alert type="error" message={tm(error)}/>:null}
      <Typography.Paragraph>{cluster.parentName?t("The sketch-placed Boulders of {value1} move as one body: drag the handle on the map to shift them, then turn and resize the arrangement below. Their drawn arrangement is kept.",{value1:cluster.parentName})
        :t("The sketch-placed Boulders move as one body: drag the handle on the map to shift them, then turn and resize the arrangement below. Their drawn arrangement is kept.")}</Typography.Paragraph>
      <Descriptions size="small" column={1} items={[
        {key:"count",label:t("Sketch-placed Boulders"),children:loadingChildren?t("Loading…"):String(pending.length)},
        {key:"shift",label:t("Shift"),children:t("{value1} m",{value1:translationMetres(transform).toFixed(1)})},
      ]}/>
      <label>{t("Rotation (degrees, clockwise)")}
        <Space style={{width:"100%"}} align="center">
          <Slider style={{width:180}} min={-180} max={180} step={0.5} value={transform.rotationDegrees} disabled={busy}
            onChange={value=>setTransform(current=>({...current,rotationDegrees:value}))}/>
          <InputNumber aria-label={t("Rotation (degrees, clockwise)")} min={-180} max={180} step={0.5} value={transform.rotationDegrees} disabled={busy}
            onChange={value=>setTransform(current=>({...current,rotationDegrees:value??0}))}/>
        </Space></label>
      <label>{t("Scale")}
        <Space style={{width:"100%"}} align="center">
          <Slider style={{width:180}} min={SKETCH_SCALE_RANGE[0]} max={SKETCH_SCALE_RANGE[1]} step={0.01} value={transform.scale} disabled={busy}
            marks={{1:"1×"}} onChange={value=>setTransform(current=>({...current,scale:clampSketchScale(value)}))}/>
          <InputNumber aria-label={t("Scale")} min={SKETCH_SCALE_RANGE[0]} max={SKETCH_SCALE_RANGE[1]} step={0.05} value={transform.scale} disabled={busy}
            onChange={value=>setTransform(current=>({...current,scale:clampSketchScale(value??1)}))}/>
        </Space></label>
      <Button icon={<RotateCcw size={16}/>} disabled={busy||!changed} onClick={()=>setTransform(IDENTITY_SKETCH_TRANSFORM)}>{t("Reset to the sketch placement")}</Button>
      <Input.TextArea aria-label={t("Correction reason")} placeholder={t("Reason for this correction (applied to every Boulder)")} maxLength={2000}
        value={reason} disabled={busy} onChange={event=>setReason(event.target.value)}/>
      <Typography.Text type="secondary">{offline.online?t("Saving positions every Boulder of the cluster by hand; Mergin-synchronized Boulders go through Mergin.")
        :t("Saving keeps these positions on your device until Rockdev checks them when connected.")}</Typography.Text>
      <Space wrap>
        <Button type="primary" loading={busy} disabled={loadingChildren||!changed||points.length<2} onClick={()=>void submit()}>{t("Save {value1} Boulder positions",{value1:points.length})}</Button>
        <Button disabled={busy} onClick={()=>onDone()}>{t("Discard draft")}</Button>
      </Space>
    </Space>
  </WorkspacePanel>;
}

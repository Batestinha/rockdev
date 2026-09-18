import { DiscoverySceneRegistrationSchema } from "@topomare/rockdev-contracts";
import { Modal, Alert, Button, Checkbox, Input, InputNumber, Select, Space, Tag, Typography } from "antd";
import { useEffect, useRef, useState } from "react";
import { z } from "zod";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { discoveryJson, discoveryPost } from "./detector-review-api.js";

const SceneResponse=DiscoverySceneRegistrationSchema.extend({revision:z.number().int().nonnegative()});
const SceneList=z.object({scenes:z.array(z.object({sceneId:z.string(),modality:z.enum(["LIDAR","VISUAL"]),sourceId:z.string(),
  bounds:z.unknown(),preview:z.unknown().nullable(),partition:z.string(),revision:z.number(),fullyReviewed:z.boolean()}).strict()).max(200)}).strict();
type Scene=ReturnType<typeof SceneResponse.parse>;
type Box=[number,number,number,number];
type AnnotationProps = {
  online:boolean;coordinate:[number,number];objectId?:string;objectRevision?:number;boulderId?:string;initialKind?:"BOULDER"|"LOW_CLIFF";onChanged?:()=>void|Promise<void>;
};
export function DiscoveryAnnotations(props:AnnotationProps) {
  const [open,setOpen]=useState(false),[opened,setOpened]=useState(false);
  return <><Button disabled={!props.online} onClick={()=>{setOpened(true);setOpen(true);}}>Teach discovery from source evidence</Button>
    <Modal title="Teach discovery from source evidence" centered open={open} onCancel={()=>setOpen(false)} footer={null}
      width="min(96vw, 1600px)" className="discovery-teaching-modal" styles={{body:{maxHeight:"calc(92dvh - 100px)",overflowY:"auto"}}}>
      {opened?<DiscoveryAnnotationEditor key={props.objectId??props.boulderId??props.coordinate.join(":")} {...props}/>:null}
    </Modal></>;
}
function DiscoveryAnnotationEditor({online,coordinate,objectId,objectRevision=0,boulderId,initialKind="BOULDER",onChanged}:{
  online:boolean;coordinate:[number,number];objectId?:string;objectRevision?:number;boulderId?:string;initialKind?:"BOULDER"|"LOW_CLIFF";onChanged?:()=>void|Promise<void>;
}) {
  const [modality,setModality]=useState<"LIDAR"|"VISUAL">("VISUAL"),[scenes,setScenes]=useState<ReturnType<typeof SceneList.parse>["scenes"]>([]);
  const [selected,setSelected]=useState<string>(),[loadedScene,setScene]=useState<Scene>(),[preview,setPreview]=useState<string>(),[error,setError]=useState<string>();
  const [box,setBox]=useState<Box>(),[kind,setKind]=useState<"BOULDER"|"LOW_CLIFF">(initialKind),[presence,setPresence]=useState(true);
  const [complete,setComplete]=useState(false),[notes,setNotes]=useState(""),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
  const [bindSelected,setBindSelected]=useState(Boolean(objectId||boulderId));
  const [currentObject,setCurrentObject]=useState(objectId),[currentObjectRevision,setCurrentObjectRevision]=useState(objectRevision);
  useEffect(()=>setCurrentObjectRevision(v=>Math.max(v,objectRevision)),[objectRevision]);
  const retry=useRef<{signature:string;request:Record<string,unknown>}|undefined>(undefined);
  const scene=loadedScene?.scene.modality===modality&&loadedScene.scene.sceneId===selected?loadedScene:undefined;
  const drag=useRef<[number,number]|undefined>(undefined),svg=useRef<SVGSVGElement>(null);
  const bounds={west:coordinate[0]-.0015,south:coordinate[1]-.0015,east:coordinate[0]+.0015,north:coordinate[1]+.0015};
  useEffect(()=>{if(!online)return;const c=new AbortController();
    const query=new URLSearchParams({...Object.fromEntries(Object.entries(bounds).map(([k,v])=>[k,String(v)])),modality});
    void discoveryJson(`/v5/rockdev/detector/scenes?${query}`,{signal:c.signal}).then(raw=>{
      if(c.signal.aborted)return;const value=SceneList.parse(raw);setScenes(value.scenes);setSelected(current=>value.scenes.some(s=>s.sceneId===current)?current:value.scenes[0]?.sceneId);
    }).catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>c.abort();
  },[online,coordinate[0],coordinate[1],modality,revision]);
  useEffect(()=>{if(!online||!selected)return;setScene(undefined);setPreview(undefined);setBox(undefined);setError(undefined);
    const c=new AbortController();let url:string|undefined;
    void (async()=>{
      const value=SceneResponse.parse(await discoveryJson(`/v5/rockdev/detector/scenes/${encodeURIComponent(selected)}`,{signal:c.signal}));
      if(c.signal.aborted)return;setScene(value);setComplete(value.scene.fullyReviewed);
      const image=await apiRequest(`/v5/rockdev/detector/scenes/${encodeURIComponent(selected)}/preview`,{signal:c.signal});
      if(!image.ok)throw new Error("Source preview is unavailable");const blob=await image.blob();
      if(blob.size>8*1024**2)throw new Error("Source preview exceeds its size limit");if(c.signal.aborted)return;
      url=URL.createObjectURL(blob);setPreview(url);
    })().catch(e=>{if(!c.signal.aborted)setError(e.message);});return()=>{c.abort();if(url)URL.revokeObjectURL(url);};
  },[online,selected,revision]);
  const point=(event:React.PointerEvent<SVGSVGElement>):[number,number]=>{
    const transform=event.currentTarget.getScreenCTM();
    const p=transform?new DOMPoint(event.clientX,event.clientY).matrixTransform(transform.inverse()):new DOMPoint();
    const window=scene!.scene.window;
    return [Math.max(0,Math.min(window.width,p.x)),Math.max(0,Math.min(window.height,p.y))];
  };
  const action=async(work:()=>Promise<unknown>)=>{setBusy(true);setError(undefined);try{await work();setRevision(n=>n+1);}catch(e){setError(e instanceof Error?e.message:"Could not save source annotation");}finally{setBusy(false);}};
  const mark=()=>action(async()=>{
    if(!scene||!box||box[2]<=box[0]||box[3]<=box[1])throw new Error("Draw a box around the object or enter its pixel bounds.");
    const data={expectedSceneRevision:scene.revision,box,kind,presence,notes,
      ...(bindSelected&&currentObject?{objectId:currentObject,expectedObjectRevision:currentObjectRevision}:{}),
      ...(bindSelected&&!currentObject&&boulderId?{boulderId}:{}),
    };
    const signature=JSON.stringify({scene:scene.scene.sceneId,data});
    if(retry.current?.signature!==signature)retry.current={signature,request:{...data,requestId:crypto.randomUUID()}};
    const result=await discoveryPost(`/v5/rockdev/detector/scenes/${encodeURIComponent(scene.scene.sceneId)}/mark`,retry.current.request) as {objectId?:string;objectRevision?:number};
    if(bindSelected&&result.objectId){setCurrentObject(result.objectId);setCurrentObjectRevision(result.objectRevision??currentObjectRevision);}
    retry.current=undefined;setBox(undefined);await onChanged?.();
  });
  return <Space direction="vertical" size="small" style={{width:"100%"}}>
    {!online?<Alert type="info" message="Connect to load sources and save annotations. Your current draft is kept open."/>:null}
    <Typography.Paragraph type="secondary">Mark objects visible in the original imagery or terrain, including boulders the detector missed. Review each modality separately. Unmarked neighbours stay unknown until you explicitly finish the whole window.</Typography.Paragraph>
    <Select aria-label="Annotation modality" value={modality} onChange={setModality} options={[{value:"VISUAL",label:"Orthophoto"},{value:"LIDAR",label:"LiDAR terrain"}]}/>
    {error?<Alert type="warning" message={error}/>:null}
    {!scenes.length?<><Typography.Text>No source windows are prepared here yet.</Typography.Text>
      <Button disabled={!online||busy} loading={busy} onClick={()=>void action(()=>discoveryPost("/v5/rockdev/detector/scan-area",bounds))}>Prepare source windows for this area</Button>
      <Button disabled={!online||busy} onClick={()=>setRevision(n=>n+1)}>Refresh windows</Button></>:<Select style={{width:"100%"}} aria-label="Source window" value={selected} onChange={setSelected}
        options={scenes.map((s,i)=>({value:s.sceneId,label:`Window ${i+1} · ${s.sourceId} · ${s.fullyReviewed?"reviewed":"incomplete"}`}))}/>}
    {scene?<>
      <Space wrap><Tag>{scene.scene.sourceId}</Tag><Tag>{scene.scene.partition.toLowerCase()} area</Tag><Tag>{scene.scene.annotations.length} marked objects</Tag></Space>
      <div className="discovery-annotation-workspace"><div className="discovery-annotation-preview">{preview?<svg ref={svg} viewBox={`0 0 ${scene.scene.window.width} ${scene.scene.window.height}`} role="img" aria-label="Source image with human object annotations"
        data-modality={scene.scene.modality} data-scene-id={scene.scene.sceneId}
        style={{width:"100%",touchAction:"none",cursor:"crosshair",background:"#202020",borderRadius:6}}
        onPointerDown={event=>{if(busy)return;event.currentTarget.setPointerCapture(event.pointerId);drag.current=point(event);setBox(undefined);}}
        onPointerMove={event=>{if(!drag.current)return;const p=point(event),a=drag.current;setBox([Math.min(a[0],p[0]),Math.min(a[1],p[1]),Math.max(a[0],p[0]),Math.max(a[1],p[1])]);}}
        onPointerUp={()=>{drag.current=undefined;}} onPointerCancel={()=>{drag.current=undefined;}}>
        <image href={preview} width={scene.scene.window.width} height={scene.scene.window.height}/>
        {scene.scene.annotations.map(a=><rect key={a.objectId} x={a.box[0]} y={a.box[1]} width={a.box[2]-a.box[0]} height={a.box[3]-a.box[1]} fill="none" stroke={a.presence?"#3eff7c":"#ff6868"} strokeWidth="1.5"/>)}
        {box?<rect x={box[0]} y={box[1]} width={box[2]-box[0]} height={box[3]-box[1]} fill="#fadb1430" stroke="#fadb14" strokeWidth="1.5"/>:null}
      </svg>:<Typography.Text>Loading source preview…</Typography.Text>}</div><div className="discovery-annotation-controls">
      <div className="discovery-annotation-bounds">{["Left","Top","Right","Bottom"].map((label,index)=><label key={label}>{label}<InputNumber aria-label={`${label} pixel`} min={0} precision={1}
        max={index%2===0?scene.scene.window.width:scene.scene.window.height} value={box?.[index]??null}
        onChange={value=>setBox(current=>{const next:Box=current?[...current]:[0,0,1,1];next[index]=value??0;return next;})}/></label>)}</div>
      <Space wrap><Select aria-label="Object kind" value={kind} onChange={setKind} options={[{value:"BOULDER",label:"Boulder"},{value:"LOW_CLIFF",label:"Short cliff (2–5 m, gentle base)"}]}/>
        <Select aria-label="Object presence" value={presence?"PRESENT":"ABSENT"} onChange={v=>setPresence(v==="PRESENT")} options={[{value:"PRESENT",label:"Object is visible"},{value:"ABSENT",label:"Not this kind of object"}]}/></Space>
      {objectId||boulderId?<Checkbox checked={bindSelected} onChange={e=>setBindSelected(e.target.checked)}>This box marks the selected recorded object</Checkbox>:null}
      <Input.TextArea rows={2} aria-label="Source annotation notes" value={notes} onChange={e=>setNotes(e.target.value)} placeholder="Notes or reason for a negative example"/>
      <Button type="primary" disabled={!online||busy||!box} loading={busy} onClick={()=>void mark()}>Save object annotation</Button>
      <Checkbox checked={complete} onChange={e=>setComplete(e.target.checked)}>Every visible target in this window has been reviewed</Checkbox>
      <Typography.Text type="secondary">Only a fully reviewed window supplies background negatives for visual training. A sand-covered beach can still contain boulders.</Typography.Text>
      <Button disabled={!online||busy} onClick={()=>void action(()=>discoveryPost(`/v5/rockdev/detector/scenes/${encodeURIComponent(scene.scene.sceneId)}/annotations`,{
        requestId:crypto.randomUUID(),expectedRevision:scene.revision,fullyReviewed:complete,reviewedRegions:scene.scene.reviewedRegions,annotations:scene.scene.annotations,
      }))}>Save window review</Button>
      </div></div>
    </>:null}
  </Space>;
}

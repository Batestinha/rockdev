import {useLanguage} from './language.js';
import {FontGradeSelect} from "./FontGradeSelect.js";
import {useLayoutEffect,useRef,useState,type PointerEvent,type ReactNode} from "react";
import {Alert,Button,Form,Input,Select,Space,Tag,Typography} from "antd";
import {CharacteristicMutationValueSchema,ROCKDEV_MARKUP_COLOURS,ROCKDEV_OFFLINE_MARKUP_CONTRACT,ROCKDEV_OFFLINE_MARKUP_MAXIMUM_PIXELS,
  type RockdevOfflineMarkupV1,type RockdevOfflineMarkupStrokeV1,type RockdevOfflineOperationV9,
  type RockdevOfflineFieldProblemV12,
  type RockdevOfflineMarkupPhotoV9Schema} from "@topomare/rockdev-contracts";
import type {z} from "zod";
import {ZodError} from "zod";
import {useRockdevOffline} from "./RockdevOfflineContext.js";

type PhotoReference=z.infer<typeof RockdevOfflineMarkupPhotoV9Schema>;
type Point={x:number;y:number};
const pointsIn=(strokes:RockdevOfflineMarkupStrokeV1[])=>strokes.reduce((sum,stroke)=>sum+stroke.points.length,0);

function MarkupImage({url,markup,number,label,children}:{url:string;markup:RockdevOfflineMarkupV1;
  number:number;label:string;children?:ReactNode}){
  const container=useRef<SVGSVGElement>(null),[displayWidth,setDisplayWidth]=useState(400);
  useLayoutEffect(()=>{
    const element=container.current;if(!element)return;
    const observer=new ResizeObserver(()=>setDisplayWidth(element.getBoundingClientRect().width||400));
    observer.observe(element);setDisplayWidth(element.getBoundingClientRect().width||400);
    return ()=>observer.disconnect();
  },[]);
  // Use a consistent presentation coordinate range. Very small originals can
  // otherwise quantize SVG font metrics differently between browser engines.
  const width=1024,height=width*markup.image.height/markup.image.width,scale=width/displayWidth;
  const last=markup.strokes.at(-1)?.points.at(-1);
  return <div style={{position:"relative",width:"100%"}}>
    <svg ref={container} viewBox={`0 0 ${width} ${height}`} role="img" aria-label={label}
      style={{display:"block",width:"100%",aspectRatio:`${width}/${height}`}}>
      <image href={url} width={width} height={height}/>
      {markup.strokes.map((stroke,index)=><g key={index}>
        <polyline points={stroke.points.map(point=>`${point.x*width},${point.y*height}`).join(" ")}
          fill="none" stroke="white" strokeWidth={stroke.widthFraction*Math.min(width,height)+2*scale}
          strokeLinecap="round" strokeLinejoin="round"/>
        <polyline points={stroke.points.map(point=>`${point.x*width},${point.y*height}`).join(" ")}
          fill="none" stroke={ROCKDEV_MARKUP_COLOURS[stroke.colour]} strokeWidth={stroke.widthFraction*Math.min(width,height)}
          strokeLinecap="round" strokeLinejoin="round"/>
        {stroke.points.length===1?<circle cx={stroke.points[0]!.x*width} cy={stroke.points[0]!.y*height}
          r={stroke.widthFraction*Math.min(width,height)/2} fill={ROCKDEV_MARKUP_COLOURS[stroke.colour]}/>:null}
      </g>)}
      {last?<text x={Math.max(5*scale,Math.min(width-70*scale,last.x*width+8*scale))}
        y={Math.max(24*scale,Math.min(height-4*scale,last.y*height))} fontSize={20*scale}
        fontWeight="bold" fill="white" stroke="black" strokeWidth={3*scale} paintOrder="stroke">{label.startsWith("Assigned")?number:`~${number}`}</text>:null}
    </svg>
    {children}
  </div>;
}

/** A photo's saved markup remains available through its original account
 * journal even after the map area is removed or the application restarts. */
export function OfflinePhotoMarkup({image,reference,url,carriedProblem,carriedNumber}:{image:{sha256:string;width:number;height:number};reference:PhotoReference;url:string;
  carriedProblem?:RockdevOfflineFieldProblemV12;carriedNumber?:number}){
  const {t,tm}=useLanguage();
  const offline=useRockdevOffline(),[editing,setEditing]=useState(false),[strokes,setStrokes]=useState<RockdevOfflineMarkupStrokeV1[]>([]);
  const [colour,setColour]=useState<RockdevOfflineMarkupStrokeV1["colour"]>("RED"),[cursor,setCursor]=useState<Point>({x:0.5,y:0.5});
  const [error,setError]=useState<string>(),[saving,setSaving]=useState(false),[form]=Form.useForm();
  const drawing=useRef<number|undefined>(undefined),keyboardStroke=useRef(false),pointer=useRef<number|undefined>(undefined);
  const entries=offline.queue.flatMap(entry=>{
    if((entry.batch.schemaVersion!==9&&entry.batch.schemaVersion!==10)||entry.batch.accountId!==offline.actorId)return [];
    const receipt=entry.receipt&&"schemaVersion" in entry.receipt&&(entry.receipt.schemaVersion===9||entry.receipt.schemaVersion===10)?entry.receipt:undefined;
    return [...entry.batch.operations].filter((operation):operation is Extract<RockdevOfflineOperationV9,{kind:"TOPO_MARKUP"}>=>
      operation.kind==="TOPO_MARKUP"&&operation.problemTarget?.sourceProblemId===carriedProblem?.problemId&&(reference.referenceKind==="PHOTO"?
        operation.photo.referenceKind==="PHOTO"&&operation.photo.photoId===reference.photoId:
        operation.photo.referenceKind==="JOURNAL_PHOTO"&&operation.photo.batchId===reference.batchId&&
          operation.photo.operationId===reference.operationId&&operation.photo.localPhotoId===reference.localPhotoId))
      .map(operation=>({operation,receipt:receipt?.results.find(result=>result.operationId===operation.operationId)}));
  });
  const existingCount=reference.referenceKind==="PHOTO"&&(offline.snapshot?.workspace.schemaVersion===12||offline.snapshot?.workspace.schemaVersion===13)?
    offline.snapshot.workspace.fieldProblems.filter(problem=>problem.photoId===reference.photoId&&problem.archiveState==="ACTIVE").length:0;
  const provisionalNumber=carriedNumber??Math.max(existingCount,...entries.map(entry=>entry.operation.provisionalNumber))+1;
  const supportedImage=image.width<=20_000&&image.height<=20_000&&image.width*image.height<=ROCKDEV_OFFLINE_MARKUP_MAXIMUM_PIXELS;
  const markup:RockdevOfflineMarkupV1={schemaVersion:1,contract:ROCKDEV_OFFLINE_MARKUP_CONTRACT,
    image,strokes};
  const point=(event:PointerEvent<SVGSVGElement>):Point=>{
    const rect=event.currentTarget.getBoundingClientRect();
    const round=(value:number)=>Math.round(Math.max(0,Math.min(1,value))*1_000_000)/1_000_000;
    return {x:round((event.clientX-rect.left)/rect.width),y:round((event.clientY-rect.top)/rect.height)};
  };
  const start=(at:Point)=>{
    drawing.current=undefined;
    if(strokes.length>=8||pointsIn(strokes)>=1024){setError("This problem has reached its drawing limit. Undo a stroke to continue.");return;}
    drawing.current=strokes.length;
    setStrokes(current=>[...current,{colour,widthFraction:0.008,points:[at]}]);setCursor(at);
  };
  const append=(at:Point)=>{const index=drawing.current;setStrokes(current=>{
    if(index===undefined||!current[index])return current;
    if(pointsIn(current)>=1024){setError("This problem has reached its drawing limit. Undo a stroke to continue.");return current;}
    const previous=current[index]!.points.at(-1)!;
    if(Math.hypot(at.x-previous.x,at.y-previous.y)<0.002)return current;
    return current.map((stroke,i)=>i===index?{...stroke,points:[...stroke.points,at]}:stroke);
  });};
  const save=async()=>{
    setSaving(true);setError(undefined);
    try{
      const values=carriedProblem?{}:await form.validateFields();
      await offline.queueOperations([{kind:"TOPO_MARKUP",operationId:crypto.randomUUID(),localProblemId:crypto.randomUUID(),
        observedAt:new Date().toISOString(),provisionalNumber,
        photo:reference,markup,...(carriedProblem?{problemTarget:{referenceKind:"REPLACEMENT_PROBLEM" as const,sourceProblemId:carriedProblem.problemId}}:{}),
        problem:carriedProblem?{problemName:carriedProblem.name,description:carriedProblem.description,
          ...(carriedProblem.gradeValue?{gradeSystem:"Font" as const,gradeValue:carriedProblem.gradeValue}:{}),
          characteristics:carriedProblem.characteristics.filter(value=>value.resolution==="DIRECT"&&
            ["LANDING","HIGHBALL","TIDE_DEPENDENT"].includes(value.key)).map(({key,valueSchemaVersion,value})=>CharacteristicMutationValueSchema.parse({key,valueSchemaVersion,value}))}:
          {problemName:values.name?.trim()||null,description:values.description,
          ...(values.grade?.trim()?{gradeSystem:"Font",gradeValue:values.grade.trim()}:{}),characteristics:[]}}]);
      setEditing(false);setStrokes([]);form.resetFields();drawing.current=undefined;keyboardStroke.current=false;
    }catch(caught){setError(caught instanceof ZodError?caught.issues[0]?.message:
      caught instanceof Error?caught.message:"The drawing could not be saved. Keep this editor open to retain it.");}
    finally{setSaving(false);}
  };
  return <Space direction="vertical" className="site-detail-stack">
    {entries.map(({operation,receipt})=><div key={operation.operationId}>
      <Typography.Text>{operation.problem.problemName??t("Device problem")} · {receipt?.stableCode??`~${operation.provisionalNumber}`}</Typography.Text>
      <Tag color={receipt?.status==="APPLIED"?"green":"blue"}>{receipt?.status==="APPLIED" ? t("Verified drawing") : receipt&&["REJECTED","REVOKED","STALE"].includes(receipt.status) ? t("Drawing needs review") : t("Drawing saved on device")}</Tag>
      <MarkupImage url={url} markup={operation.markup} number={receipt?.assignedNumber??operation.provisionalNumber}
        label={receipt?.status==="APPLIED" ? t("Assigned problem drawing") : t("Provisional problem drawing")}/>
    </div>)}
    {!supportedImage?<Alert type="info" message={t("Drawings require a photo of at most 20 megapixels. The original photo remains saved.")}/>:null}
    {!editing?<Button disabled={!supportedImage||!offline.canCapture("rockdev.topo.draw")||provisionalNumber>9999||Boolean(carriedProblem&&entries.length)}
      onClick={()=>{setEditing(true);setError(undefined);}}>{carriedProblem ? t("Redraw carried problem on device") : t("Draw a problem on device")}</Button>:<>
      <Typography.Text>{t("Problem ~{value1}. Draw with a finger or mouse. With the drawing focused, use arrow keys to move and Enter to add points; Escape ends a stroke.", {value1: provisionalNumber})}</Typography.Text>
      <Select aria-label={t("Drawing colour")} value={colour} onChange={setColour} options={Object.keys(ROCKDEV_MARKUP_COLOURS)
        .map(value=>({value,label:value.charAt(0)+value.slice(1).toLowerCase()}))}/>
      <MarkupImage url={url} markup={markup} number={provisionalNumber} label={t("Provisional problem drawing")}>
        <svg viewBox="0 0 1 1" preserveAspectRatio="none" tabIndex={0} role="application" aria-label={t("Photo markup drawing surface")}
          style={{position:"absolute",inset:0,width:"100%",height:"100%",touchAction:"none",cursor:"crosshair"}}
          onPointerDown={event=>{if(saving||event.button!==0||pointer.current!==undefined)return;
            keyboardStroke.current=false;pointer.current=event.pointerId;event.currentTarget.setPointerCapture(event.pointerId);start(point(event));}}
          onPointerMove={event=>{if(pointer.current===event.pointerId&&drawing.current!==undefined){const at=point(event);append(at);setCursor(at);}}}
          onPointerUp={event=>{if(pointer.current!==event.pointerId)return;append(point(event));drawing.current=undefined;
            pointer.current=undefined;event.currentTarget.releasePointerCapture(event.pointerId);}}
          onPointerCancel={()=>{pointer.current=undefined;drawing.current=undefined;}}
          onKeyDown={event=>{
            if(saving)return;
            const step=event.shiftKey?0.1:0.01;
            if(["ArrowLeft","ArrowRight","ArrowUp","ArrowDown"].includes(event.key)){
              event.preventDefault();setCursor(current=>({x:Math.max(0,Math.min(1,current.x+(event.key==="ArrowRight"?step:event.key==="ArrowLeft"?-step:0))),
                y:Math.max(0,Math.min(1,current.y+(event.key==="ArrowDown"?step:event.key==="ArrowUp"?-step:0)))}));
            }else if(event.key==="Enter"||event.key===" "){
              event.preventDefault();if(keyboardStroke.current)append(cursor);else{start(cursor);keyboardStroke.current=drawing.current!==undefined;}
            }else if(event.key==="Escape"){drawing.current=undefined;keyboardStroke.current=false;}
          }}>
          <circle cx={cursor.x} cy={cursor.y} r="0.012" fill="none" stroke="white" strokeWidth="0.004"/>
        </svg>
      </MarkupImage>
      <Space><Button disabled={saving||!strokes.length} onClick={()=>{setStrokes(current=>current.slice(0,-1));drawing.current=undefined;keyboardStroke.current=false;}}>{t("Undo stroke")}</Button>
        <Button disabled={saving||!strokes.length} onClick={()=>{setStrokes([]);drawing.current=undefined;keyboardStroke.current=false;}}>{t("Clear drawing")}</Button></Space>
      {carriedProblem?<Typography.Text>{t("Carried details: {value1} · {value2} · {value3}", {value1: carriedProblem.name??carriedProblem.stableCode, value2: carriedProblem.gradeValue??"No grade", value3: carriedProblem.description})}</Typography.Text>:<Form form={form} layout="vertical"
        name={`offline-markup-${reference.referenceKind==="PHOTO"?reference.photoId:reference.localPhotoId}`}>
        <Form.Item name="name" label={t("Problem name")}><Input maxLength={240}/></Form.Item>
        <Form.Item name="grade" label={t("Font grade")}><FontGradeSelect/></Form.Item>
        <Form.Item name="description" label={t("Problem description")} rules={[{required:true,whitespace:true,message:t("Describe the start and finish")}]}>
          <Input.TextArea maxLength={10000} rows={3}/></Form.Item>
      </Form>}
      <Button type="primary" loading={saving} disabled={!strokes.length} onClick={()=>void save()}>{t("Save drawing on device")}</Button>
    </>}
    {error?<Alert type="warning" message={tm(error)}/>:null}
  </Space>;
}

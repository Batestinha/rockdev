import {useEffect,useState} from "react";
import {Alert,Button,Card,Input,Space,Table,Tag,Typography} from "antd";
import {z} from "zod";
import {useLanguage} from "./language.js";
import {discoveryJson,discoveryPost} from "./detector-review-api.js";

const BoulderStatus=z.enum(["FOUND","MISSED","NOT_ASSESSED"]);
const Run=z.object({scannerRevision:z.string(),jobId:z.string(),finishedAt:z.string(),candidates:z.number(),matched:z.number(),known:z.number(),recall:z.number().nullable(),
  assessedShare:z.number().nullable().default(null),assessedKnown:z.number().nullable().default(null),
  boulders:z.array(z.object({placeId:z.string(),name:z.string().nullable(),status:BoulderStatus})).optional()});
const Partition=z.object({positiveObjects:z.number(),negativeObjects:z.number(),geographicAreas:z.number()});
const Kind=z.enum(["KNOWN_BOULDERS","NEGATIVE"]);
const Health=z.object({
  observedAt:z.string(),
  pipeline:z.object({queuePaused:z.boolean(),queueChangedAt:z.string().nullable(),pendingCells:z.number(),readyBatches:z.number(),
    scannerRevision:z.string().nullable(),lastScanAt:z.string().nullable(),runningScans:z.number(),queuedScans:z.number(),
    recentScanCandidates:z.array(z.number()),
    alerts:z.array(z.object({code:z.enum(["QUEUE_PAUSED","NO_RECENT_SCAN","SCANS_FIND_NOTHING","NO_SCANNER_REVISION","CANARY_FAILED"]),
      severity:z.enum(["error","warning"]),since:z.string().nullable()}))}),
  canaries:z.object({matchMetres:z.number(),minimumBoulders:z.number(),recallTolerance:z.number(),negativeCeiling:z.number(),
    cells:z.array(z.object({cellX:z.number(),cellY:z.number(),kind:Kind,note:z.string(),knownBoulders:z.number(),group:z.string(),
      current:Run.nullable(),previous:Run.nullable(),verdict:z.enum(["PASS","FAIL","NOT_RUN"]),reason:z.string().nullable(),runs:z.array(Run)})),
    proposals:z.array(z.object({cellX:z.number(),cellY:z.number(),knownBoulders:z.number(),recommended:z.boolean(),group:z.string()}))}),
  learning:z.object({objects:z.object({eligiblePlaces:z.number(),canaryHeldOut:z.number().default(0),learningPlaces:z.number().optional(),
      byPartition:z.record(z.number()).default({}),matchedToCandidate:z.number(),unmatched:z.record(z.number()),ineligible:z.record(z.number())}),
    readiness:z.array(z.object({kind:z.string(),partitions:z.record(Partition),ready:z.boolean(),
      blockers:z.array(z.object({partition:z.string(),measure:z.enum(["POSITIVES","NEGATIVES","AREAS"]),have:z.number(),need:z.number()}))})).default([]),
    areas:z.record(z.number())}),
});
type Health=z.infer<typeof Health>;
type CanaryCell={x:number;y:number;kind:z.infer<typeof Kind>;note:string};

const percent=(value:number|null|undefined)=>value==null?"—":`${Math.round(value*100)}%`;

/** Whether each LiDAR stage is moving, whether the scanner finds the boulders known to be in the
 * canary cells, and why each established place is or is not a learning example. */
export function LidarPipelineHealthPanel({online=true}:{online?:boolean}) {
  const {t,tm}=useLanguage();
  const [health,setHealth]=useState<Health>(),[error,setError]=useState<string>(),[busy,setBusy]=useState(false),[revision,setRevision]=useState(0);
  const [negative,setNegative]=useState("");
  useEffect(()=>{const c=new AbortController();const load=async()=>{
    try{const next=Health.parse(await discoveryJson("/v5/rockdev/detector/lidar-health",{signal:c.signal}));if(!c.signal.aborted){setHealth(next);setError(undefined);}}
    catch(e){if(!c.signal.aborted)setError(e instanceof Error?e.message:"LiDAR pipeline status unavailable");}
  };void load();const timer=setInterval(()=>void load(),60000);return()=>{c.abort();clearInterval(timer);};},[revision]);
  const post=async(path:string,body:unknown)=>{setBusy(true);try{await discoveryPost(path,body);setRevision(n=>n+1);}
    catch(e){setError(e instanceof Error?e.message:"LiDAR pipeline action failed");}finally{setBusy(false);}};
  const current:CanaryCell[]=(health?.canaries.cells??[]).map(c=>({x:c.cellX,y:c.cellY,kind:c.kind,note:c.note}));
  const save=(cells:CanaryCell[])=>post("/v5/rockdev/detector/canaries",{cells});
  const when=(value:string|null)=>value?new Date(value).toLocaleString():t("never");
  const alertText:Record<Health["pipeline"]["alerts"][number]["code"],string>={
    QUEUE_PAUSED:t("The scan queue is paused while cells wait to be scanned."),
    NO_RECENT_SCAN:t("Cells are waiting, but no scan has finished for more than a day. Check host admission in Activity."),
    SCANS_FIND_NOTHING:t("The last scans found no candidates at all. Check the scanner before scanning more."),
    NO_SCANNER_REVISION:t("No scanner revision is active, so no scan can be prepared."),
    CANARY_FAILED:t("A canary cell failed with the current scanner revision."),
  };
  const reasonText=(reason:string|null)=>reason==="NO_KNOWN_BOULDER_FOUND"?t("finds none of the known boulders"):
    reason==="LOW_RECALL"?t("finds fewer than half of the known boulders"):
    reason==="NOT_ASSESSED"?t("never assessed the ground under most known boulders"):
    reason==="RECALL_DROPPED"?t("finds fewer known boulders than the previous revision"):
    reason==="TOO_MANY_CANDIDATES_WITHOUT_BOULDERS"?t("proposes many boulders where there are none"):
    reason==="NOT_SCANNED_BY_CURRENT_REVISION"?t("not scanned by the current revision yet"):"";
  const placeReason=(code:string)=>({POSITION_APPROXIMATE:t("Position not precise to 10 m"),POSITION_UNRESOLVED:t("No position"),
    NO_INDEPENDENT_EVIDENCE:t("No independent evidence that it exists"),POSITION_CHANGED:t("Shown position differs from its evidence"),
    WITHDRAWN_OR_ABSENT:t("Withdrawn or reported absent"),NOT_PHYSICAL:t("Not a physical place"),NOT_ADVANCED:t("Not established"),
    MISSING_DETECTION:t("Scanned, but no candidate at the boulder"),WAITING_SOURCE:t("Not scanned yet"),AMBIGUOUS_MATCH:t("Several candidates or places overlap"),
    ELIGIBLE:t("Usable area evidence"),INACTIVE:t("Inactive"),POSITION_SKETCH:t("Drawn from a guide's sketch"),NO_BOUNDED_AREA:t("No bounded area"),
    AREA_TOO_BROAD:t("Area wider than 5 km"),NOT_ESTABLISHED_PHYSICAL_PLACE:t("Not an established physical place"),
    NO_CURRENT_INDEPENDENT_PRESENCE:t("No current independent presence")} as Record<string,string>)[code]??code;
  const partitionName=(code:string)=>({TRAIN:t("Training set"),VALIDATION:t("Validation set"),TEST:t("Test set"),BUFFER:t("Separation buffer")} as Record<string,string>)[code]??code;
  const kindName=(code:string)=>code==="LOW_CLIFF"?t("Low-cliff"):t("Boulder-candidate");
  const measureName=(code:string)=>code==="POSITIVES"?t("confirmed places"):code==="NEGATIVES"?t("rejected candidates"):t("geographic areas");
  const counts=(record:Record<string,number>)=>Object.entries(record).sort((a,b)=>b[1]-a[1]).map(([code,n])=>({code,n}));
  if(!health)return <Card size="small" title={t("LiDAR pipeline")}>{error?<Alert type="warning" message={tm(error)}/>:<Typography.Text type="secondary">{t("Loading…")}</Typography.Text>}</Card>;
  const p=health.pipeline;
  return <Card size="small" title={t("LiDAR pipeline")} extra={<Button size="small" onClick={()=>setRevision(n=>n+1)}>{t("Refresh")}</Button>}>
    <Space direction="vertical" style={{width:"100%"}} size="middle">
      {error?<Alert type="warning" message={tm(error)}/>:null}
      {p.alerts.map(a=><Alert key={a.code} type={a.severity} showIcon message={alertText[a.code]}
        description={a.since?t("Since {value1}",{value1:when(a.since)}):undefined}/>)}
      {!p.alerts.length?<Alert type="success" showIcon message={t("Every LiDAR stage is moving.")}/>:null}
      <Space wrap>
        <Tag color={p.queuePaused?"red":"green"}>{p.queuePaused?t("Scan queue paused"):t("Scan queue running")}</Tag>
        <Typography.Text>{t("{value1} cells waiting · {value2} batch ready · {value3} scans running · {value4} queued",{value1:p.pendingCells,value2:p.readyBatches,value3:p.runningScans,value4:p.queuedScans})}</Typography.Text>
      </Space>
      <Typography.Text>{t("Last scan: {value1}. Candidates in the last scans: {value2}.",{value1:when(p.lastScanAt),value2:p.recentScanCandidates.join(", ")||"—"})}</Typography.Text>
      <Typography.Text type="secondary">{t("Scanner revision")} <Typography.Text code>{p.scannerRevision?.slice(0,12)??t("none")}</Typography.Text>{" · "}
        {t("Scans run in the background at low priority; host admission is shown in Activity.")}</Typography.Text>

      <Typography.Title level={5} style={{margin:0}}>{t("Canary cells")}</Typography.Title>
      <Typography.Paragraph type="secondary" style={{margin:0}}>{t("512 m cells where many boulders are placed precisely, plus cells known to have none. A scanner revision fails a cell when it finds fewer than half of its known boulders, finds {value1} fewer than the previous revision, or proposes more than {value2} boulders in a cell without any. It also fails when the scan could not assess the ground under most of the known boulders. A candidate counts when it is within {value3} m of a known boulder plus that boulder's uncertainty. Canary cells are never used for learning.",{value1:percent(health.canaries.recallTolerance),value2:health.canaries.negativeCeiling,value3:health.canaries.matchMetres})}</Typography.Paragraph>
      <Table size="small" pagination={false} rowKey={c=>`${c.cellX}:${c.cellY}`} dataSource={health.canaries.cells} scroll={{x:720}}
        expandable={{rowExpandable:c=>Boolean(c.current?.boulders?.length),expandedRowRender:c=><Space wrap>{(c.current?.boulders??[]).map(b=>
          <Tag key={b.placeId} color={b.status==="FOUND"?"green":b.status==="MISSED"?"red":"orange"}>
            {(b.name??t("Unnamed boulder"))+" · "+(b.status==="FOUND"?t("found"):b.status==="MISSED"?t("missed"):t("not assessed"))}</Tag>)}</Space>}}
        locale={{emptyText:t("No canary cells chosen yet. Add the recommended cells below.")}}
        columns={[{title:t("Cell"),render:(_,c)=><Typography.Text code>{c.cellX}:{c.cellY}</Typography.Text>},
          {title:t("Type"),render:(_,c)=>c.kind==="NEGATIVE"?<Tag>{t("No boulders")}</Tag>:<Tag color="blue">{t("Known boulders")}</Tag>},
          {title:t("Known boulders"),dataIndex:"knownBoulders"},
          {title:t("Current revision"),render:(_,c)=>c.current?<Space direction="vertical" size={0}>
            <span>{t("{value1} candidates · {value2} of {value3} found · {value4}",{value1:c.current.candidates,value2:c.current.matched,value3:c.current.known,value4:percent(c.current.recall)})}</span>
            {c.current.assessedShare!=null?<Typography.Text type="secondary">{t("Assessed {value1} of the cell · {value2} of {value3} known boulders inside",
              {value1:percent(c.current.assessedShare),value2:c.current.assessedKnown??0,value3:c.current.known})}</Typography.Text>:null}</Space>:"—"},
          {title:t("Previous revision"),render:(_,c)=>c.previous?`${percent(c.previous.recall)} · ${c.previous.candidates}`:"—"},
          {title:t("Result"),render:(_,c)=><Space direction="vertical" size={0}><Tag color={c.verdict==="PASS"?"green":c.verdict==="FAIL"?"red":"default"}>
            {c.verdict==="PASS"?t("Pass"):c.verdict==="FAIL"?t("Fail"):t("Not run")}</Tag><Typography.Text type="secondary">{reasonText(c.reason)}</Typography.Text></Space>},
          {title:"",render:(_,c)=><Button size="small" disabled={busy||!online} onClick={()=>void save(current.filter(x=>x.x!==c.cellX||x.y!==c.cellY))}>{t("Remove")}</Button>}]}/>
      <Space wrap>
        <Button type="primary" disabled={busy||!online||!current.length} onClick={()=>void post("/v5/rockdev/detector/canaries/scan",{})}>{t("Scan canary cells")}</Button>
        <Input style={{width:160}} placeholder={t("Cell x:y")} value={negative} onChange={e=>setNegative(e.target.value)}/>
        <Button disabled={busy||!online||!/^-?\d+:-?\d+$/u.test(negative.trim())} onClick={()=>{const [x,y]=negative.trim().split(":").map(Number) as [number,number];
          setNegative("");void save([...current.filter(c=>c.x!==x||c.y!==y),{x,y,kind:"NEGATIVE",note:""}]);}}>{t("Add as a cell without boulders")}</Button>
      </Space>
      <Table size="small" pagination={false} rowKey={c=>`${c.cellX}:${c.cellY}`} dataSource={health.canaries.proposals}
        title={()=>t("Cells with precisely placed boulders (at least {value1} recommended)",{value1:health.canaries.minimumBoulders})}
        columns={[{title:t("Cell"),render:(_,c)=><Typography.Text code>{c.cellX}:{c.cellY}</Typography.Text>},
          {title:t("Known boulders"),dataIndex:"knownBoulders"},
          {title:t("Learning area"),dataIndex:"group"},
          {title:"",render:(_,c)=><Space>{c.recommended?<Tag color="green">{t("Recommended")}</Tag>:null}
            <Button size="small" disabled={busy||!online} onClick={()=>void save([...current,{x:c.cellX,y:c.cellY,kind:"KNOWN_BOULDERS",note:""}])}>{t("Add")}</Button></Space>}]}/>

      <Typography.Title level={5} style={{margin:0}}>{t("Learning inputs")}</Typography.Title>
      <Typography.Text>{t("{value1} established boulders are precise enough to be examples: {value2} are held out in canary cells and {value3} can be learnt from; {value4} of them have a matching scanner candidate.",
        {value1:health.learning.objects.eligiblePlaces,value2:health.learning.objects.canaryHeldOut,value3:health.learning.objects.learningPlaces??health.learning.objects.eligiblePlaces-health.learning.objects.canaryHeldOut,value4:health.learning.objects.matchedToCandidate})}</Typography.Text>
      {Object.keys(health.learning.objects.byPartition).length?<Typography.Text type="secondary">{t("By geographic partition: {value1}. Buffer places separate the partitions and are never learnt from.",
        {value1:Object.entries(health.learning.objects.byPartition).sort().map(([k,n])=>`${partitionName(k)} ${n}`).join(" · ")})}</Typography.Text>:null}
      {health.learning.readiness.map(r=>r.ready&&!r.blockers.length?<Alert key={r.kind} type="success" showIcon message={t("{value1} ranker: enough examples to train and evaluate.",{value1:kindName(r.kind)})}/>:
        <Alert key={r.kind} type="info" showIcon message={t("{value1} ranker cannot train yet",{value1:kindName(r.kind)})}
          description={r.blockers.map(b=>t("{value1}: {value2} {value3} of {value4} needed",{value1:partitionName(b.partition),value2:b.have,value3:measureName(b.measure),value4:b.need})).join(" · ")}/>)}
      <Table size="small" pagination={false} rowKey="code" dataSource={[...counts(health.learning.objects.unmatched),...counts(health.learning.objects.ineligible)]}
        title={()=>t("Why other established boulders are not examples")}
        columns={[{title:t("Reason"),dataIndex:"code",render:(code:string)=>placeReason(code)},{title:t("Places"),dataIndex:"n"}]}/>
      <Table size="small" pagination={false} rowKey="code" dataSource={counts(health.learning.areas)} title={()=>t("Area evidence by outcome")}
        columns={[{title:t("Outcome"),dataIndex:"code",render:(code:string)=>placeReason(code)},{title:t("Places"),dataIndex:"n"}]}/>
    </Space>
  </Card>;
}

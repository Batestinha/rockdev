import {
  canonicalJson, RockdevLnegPrepareRequestSchema,
  type RockdevDetectorGenerationProfile, type RockdevDetectorModelV3View, type RockdevDetectorRunV3View,
  type RockdevLnegPrepareRequest, type RockdevLnegPreparedInput,
} from "@topomare/rockdev-contracts";
import { Alert, Button, Card, Collapse, Descriptions, InputNumber, List, Select, Space, Tabs, Tag, Typography } from "antd";
import { Download, FlaskConical, RefreshCw } from "lucide-react";
import { useEffect, useState } from "react";
import { listDetectorModels, listDetectorRuns } from "./detector-administration-api.js";
import { importLnegFile, lnegHistory, lnegStatus, loadLnegInput, loadLnegPublication, prepareLnegExperiment, runLnegExperiment } from "./lneg-api.js";

type Props={areaId:string|undefined;profiles:RockdevDetectorGenerationProfile[]};
type History=Awaited<ReturnType<typeof lnegHistory>>;
type Batch=Extract<History,{batches:unknown}>["batches"][number];
const message=(error:unknown)=>error instanceof Error?error.message:"The LNEG request failed.";
function download(value:unknown, name:string) {
  const url=URL.createObjectURL(new Blob([canonicalJson(value)],{type:"application/json"}));
  const anchor=document.createElement("a");anchor.href=url;anchor.download=name;anchor.click();
  setTimeout(()=>URL.revokeObjectURL(url),1000);
}
function Experiments({areaId,profiles}:Props) {
  const [enabled,setEnabled]=useState<boolean>();
  const [error,setError]=useState<string>();const [notice,setNotice]=useState<string>();const [busy,setBusy]=useState(false);
  const [revision,setRevision]=useState(0);
  const [models,setModels]=useState<RockdevDetectorModelV3View[]>([]),[runs,setRuns]=useState<RockdevDetectorRunV3View[]>([]);
  const [modelCursor,setModelCursor]=useState<string>(),[runCursor,setRunCursor]=useState<string>();
  const [nextModel,setNextModel]=useState<string|null>(null),[nextRun,setNextRun]=useState<string|null>(null);
  const [profileId,setProfileId]=useState<string>(),[receiptId,setReceiptId]=useState<string>(),[runId,setRunId]=useState<string>();
  const [batch,setBatch]=useState<Batch>(),[batches,setBatches]=useState<Batch[]>([]),[regularization,setRegularization]=useState(.0001);
  const [request,setRequest]=useState<RockdevLnegPrepareRequest>(),[prepared,setPrepared]=useState<RockdevLnegPreparedInput>();
  const [kind,setKind]=useState<"inputs"|"experiments"|"contexts">("inputs"),[history,setHistory]=useState<History>();
  const [pages,setPages]=useState<(string|undefined)[]>([undefined]);const cursor=pages.at(-1);
  const [importKind,setImportKind]=useState<"source"|"batch"|"publication">("source"),[file,setFile]=useState<File>();
  const refresh=()=>{setRevision(value=>value+1);setModelCursor(undefined);setRunCursor(undefined);setPages([undefined]);};
  useEffect(()=>{const controller=new AbortController();void lnegStatus(controller.signal).then(value=>setEnabled(value.enabled))
    .catch(error=>{if(!controller.signal.aborted)setError(message(error));});return()=>controller.abort();},[revision]);
  useEffect(()=>{setModelCursor(undefined);setRunCursor(undefined);setProfileId(undefined);setReceiptId(undefined);setRunId(undefined);},[areaId]);
  useEffect(()=>{
    if(!enabled || !areaId)return;
    const controller=new AbortController();
    void Promise.all([listDetectorModels({areaPlaceId:areaId,...(modelCursor?{beforeReceiptId:modelCursor}:{})},controller.signal),
      listDetectorRuns({areaPlaceId:areaId,...(runCursor?{beforeJobId:runCursor}:{})},controller.signal)])
      .then(([models,runs])=>{if(!controller.signal.aborted){setModels(models.models);setNextModel(models.nextReceiptId);setRuns(runs.runs);setNextRun(runs.nextJobId);}})
      .catch(error=>{if(!controller.signal.aborted)setError(message(error));});return()=>controller.abort();
  },[enabled,areaId,modelCursor,runCursor,revision]);
  useEffect(()=>{
    if(!enabled)return;const controller=new AbortController();setHistory(undefined);
    void lnegHistory(kind,cursor,controller.signal).then(result=>{if(!controller.signal.aborted){setHistory(result);if("batches"in result)setBatches(result.batches);}})
      .catch(error=>{if(!controller.signal.aborted)setError(message(error));});
    if(kind!=="contexts")void lnegHistory("contexts",undefined,controller.signal).then(result=>{if(!controller.signal.aborted&&"batches"in result)setBatches(result.batches);})
      .catch(error=>{if(!controller.signal.aborted)setError(message(error));});
    return()=>controller.abort();
  },[enabled,kind,cursor,revision]);
  async function perform(action:()=>Promise<void>){if(busy)return;setBusy(true);setError(undefined);setNotice(undefined);try{await action();}catch(error){setError(message(error));}finally{setBusy(false);}}
  async function prepare(){
    const reviewed=request??RockdevLnegPrepareRequestSchema.parse({mutationId:crypto.randomUUID(),trainingReceiptId:receiptId,
      generationProfileId:profileId,candidateRunId:runId,contextReleaseId:batch?.release.contextReleaseId,featureBatchId:batch?.batchId,regularization});
    setRequest(reviewed);const input=await prepareLnegExperiment(reviewed);setPrepared(input);refresh();
    setNotice(input.replayed?"Recovered the prepared experiment.":"Experiment inputs prepared. Review the comparison inputs below before running.");
  }
  const frozen=!!request||!!prepared;
  const batchOptions=batch&&!batches.some(row=>row.batchId===batch.batchId)?[batch,...batches]:batches;
  return <Space direction="vertical" size="middle" style={{width:"100%"}}>
    <Space wrap><Tag color="purple">Shadow experiment · 1:1,000,000</Tag><Button icon={<RefreshCw size={16}/>} disabled={busy} onClick={refresh}>Refresh experiments</Button></Space>
    <Typography.Paragraph>Compare LiDAR scores with coarse geological context. Experimental results are shown during field review and are never used for place creation or production ranking.</Typography.Paragraph>
    {error?<Alert type="error" message={error} description={request?"Retry retains the reviewed inputs and recovers any completed operation.":undefined}/>:null}
    {notice?<Alert type="success" message={notice}/>:null}
    {enabled===false?<Alert type="info" message="LNEG experiments are disabled in this deployment."/>:null}
    {enabled?<>
      {!areaId?<Alert type="info" message="Choose an Area in detector administration to prepare an experiment."/>:null}
      <Card size="small" title="Prepare a comparison">
        <Space direction="vertical" style={{width:"100%"}}>
          <Select aria-label="LNEG generation profile" placeholder="Generation profile" style={{width:"100%"}} value={profileId} disabled={frozen||!areaId||busy}
            options={profiles.map(profile=>({value:profile.profileId,label:profile.name}))} onChange={value=>{setProfileId(value);setRunId(undefined);}}/>
          <Select aria-label="LNEG baseline model" placeholder="Current CNN baseline" style={{width:"100%"}} value={receiptId} disabled={frozen||!areaId||busy}
            options={models.filter(model=>model.state!=="STALE").map(model=>({value:model.receiptId,label:`${model.modelVersion} · ${model.examples} examples · ${model.state}`}))} onChange={setReceiptId}/>
          <Button size="small" disabled={!nextModel||frozen||busy} onClick={()=>setModelCursor(nextModel??undefined)}>Older models</Button>
          <Select aria-label="LNEG prediction run" placeholder="Completed candidate run" style={{width:"100%"}} value={runId} disabled={frozen||!profileId||busy}
            options={runs.filter(run=>run.profileId===profileId&&run.runId&&run.counts.candidates>0).map(run=>({value:run.runId!,label:`${new Date(run.queuedAt).toLocaleString()} · ${run.counts.candidates} candidates · ${run.mode}`}))} onChange={setRunId}/>
          <Button size="small" disabled={!nextRun||frozen||busy} onClick={()=>setRunCursor(nextRun??undefined)}>Older runs</Button>
          <Select aria-label="LNEG context batch" placeholder="Reviewed context batch" style={{width:"100%"}} value={batch?.batchId} disabled={frozen||busy}
            options={batchOptions.map(row=>({value:row.batchId,label:`${row.lithologyCollectionId} · ${row.featureCount} features · ${new Date(row.acquiredAt).toLocaleDateString()}`}))}
            onChange={value=>setBatch(batchOptions.find(row=>row.batchId===value))}/>
          <Typography.Text>Regularization <InputNumber aria-label="LNEG regularization" min={.000001} max={100} step={.0001} value={regularization} disabled={frozen||busy} onChange={value=>{if(value!==null)setRegularization(value);}}/></Typography.Text>
          <Space><Button type="primary" loading={busy} disabled={!!prepared||!areaId||(!request&&(!receiptId||!runId||!profileId||!batch))} onClick={()=>void perform(prepare)}>{request?"Retry preparation":"Prepare experiment"}</Button>
            {frozen?<Button disabled={busy} onClick={()=>{setRequest(undefined);setPrepared(undefined);}}>Start another comparison</Button>:null}</Space>
        </Space>
      </Card>
      {prepared?<Card size="small" title="Prepared experiment"><Descriptions column={1} size="small" items={[
        {key:"id",label:"Experiment",children:<Typography.Text copyable>{prepared.input.experimentId}</Typography.Text>},
        {key:"model",label:"CNN baseline",children:prepared.input.basis.baselineModelVersion},
        {key:"counts",label:"Evidence",children:`${prepared.input.examples.filter(row=>row.truth).length} manual positives; ${prepared.input.examples.filter(row=>!row.truth).length} field negatives; ${prepared.input.candidates.length} predictions`},
        {key:"split",label:"Evaluation",children:`${prepared.input.examples.filter(row=>row.partition==="HOLDOUT").length} examples held out from training`},
        {key:"sha",label:"Input digest",children:<Typography.Text copyable>{prepared.inputSha256}</Typography.Text>},
      ]}/><Space><Button type="primary" loading={busy} onClick={()=>void perform(async()=>{const result=await runLnegExperiment(prepared);setNotice(`${result.replayed?"Recovered":"Published"} shadow experiment. See comparison history for held-out metrics.`);setKind("experiments");refresh();})}>Run or recover experiment</Button>
        <Button icon={<Download size={16}/>} onClick={()=>download(prepared,`lneg-${prepared.input.experimentId}.input.json`)}>Download training input</Button></Space></Card>:null}
      <Tabs activeKey={kind} onChange={value=>{setKind(value as typeof kind);setPages([undefined]);}} items={[
        {key:"inputs",label:"Prepared inputs"},{key:"experiments",label:"Comparisons"},{key:"contexts",label:"Context batches"}]}/>
      {history&&"inputs"in history?<List dataSource={history.inputs} renderItem={row=><List.Item actions={[<Button key="open" disabled={busy} onClick={()=>void perform(async()=>{setPrepared(await loadLnegInput(row.experimentId));setRequest(undefined);})}>Open / recover</Button>]}>
        <List.Item.Meta title={`${row.basis.baselineModelVersion} · ${row.published?"Published":"Prepared"}`} description={`${new Date(row.preparedAt).toLocaleString()} · ${row.examples} examples · ${row.candidates} predictions`}/></List.Item>}/>:null}
      {history&&"experiments"in history?<List dataSource={history.experiments} renderItem={row=><List.Item style={{display:"block"}}><Typography.Text strong>{row.experiment.basis.baselineModelVersion}</Typography.Text> <Tag>{row.current?"Current":"Historical"}</Tag>
        <Typography.Paragraph>{new Date(row.publishedAt).toLocaleString()} · published by {row.publishedBy}</Typography.Paragraph>
        <Descriptions column={1} size="small" items={[...["precision","recall","averagePrecision","brierScore"].map(key=>{const metric=key as keyof typeof row.experiment.deltas;return{key,label:key,children:`Baseline ${row.experiment.baseline[metric].toFixed(4)} · geology ${row.experiment.experimental[metric].toFixed(4)} · change ${row.experiment.deltas[metric].toFixed(4)}`};}),
          {key:"coverage",label:"Context coverage",children:`${(100*row.experiment.experimental.coverage).toFixed(1)}%`},
          {key:"context",label:"Context source / batch",children:`${row.experiment.basis.contextReleaseId} / ${row.experiment.basis.featureBatchId}`},
          {key:"model",label:"Model digest",children:<Typography.Text copyable>{row.experiment.modelSha256}</Typography.Text>},
        ]}/>{row.experiment.warnings.length?<Alert type="warning" message={row.experiment.warnings.join(", ")}/>:null}
        <Button icon={<Download size={16}/>} disabled={busy} onClick={()=>void perform(async()=>download(await loadLnegPublication(row.experiment),`lneg-${row.experiment.experimentId}.result.json`))}>Download model and results</Button></List.Item>}/>:null}
      {history&&"batches"in history?<List dataSource={history.batches} renderItem={row=><List.Item style={{display:"block"}}><Typography.Text strong>{row.lithologyCollectionId} / {row.faultCollectionId}</Typography.Text>
        <Typography.Paragraph>{row.featureCount} features · {new Date(row.acquiredAt).toLocaleString()} · NON_COMMERCIAL · reviewed by {row.registeredBy}</Typography.Paragraph>
        <Typography.Paragraph>Source review: <Typography.Text copyable>{row.sourceReviewSha256}</Typography.Text></Typography.Paragraph>
        <Space><Typography.Link href={row.release.sourceMetadataUrl} target="_blank" rel="noreferrer">Source metadata</Typography.Link><Button disabled={frozen||busy} onClick={()=>setBatch(row)}>Use this batch</Button></Space></List.Item>}/>:null}
      <Space><Button disabled={busy||pages.length===1} onClick={()=>setPages(values=>values.slice(0,-1))}>Previous page</Button><Button disabled={busy||!history?.nextBeforeId} onClick={()=>{if(history?.nextBeforeId)setPages(values=>[...values,history.nextBeforeId!]);}}>Next page</Button></Space>
      <Collapse items={[{key:"imports",label:"Import reviewed source, feature batch or offline result",children:<Space direction="vertical" style={{width:"100%"}}>
        <Typography.Paragraph>Import the reviewed source registration before its feature batch. Offline results must use an input downloaded from this workflow.</Typography.Paragraph>
        <Select aria-label="LNEG import kind" value={importKind} disabled={busy} options={[{value:"source",label:"Reviewed source registration"},{value:"batch",label:"Acquired feature batch"},{value:"publication",label:"Offline experiment result"}]} onChange={value=>{setImportKind(value);setFile(undefined);}}/>
        <input key={importKind} aria-label="LNEG reviewed JSON file" type="file" accept="application/json,.json" disabled={busy} onChange={event=>setFile(event.target.files?.[0])}/>
        {file?<Typography.Text>{file.name} · {file.size.toLocaleString()} bytes</Typography.Text>:null}
        <Button disabled={!file} loading={busy} onClick={()=>void perform(async()=>{if(!file)return;const replayed=await importLnegFile(importKind,file);setNotice(replayed?"Recovered the existing import.":"Import accepted.");refresh();})}>Import reviewed file / retry</Button>
      </Space>}]}/>
    </>:null}
  </Space>;
}
export function LnegExperimentsPanel(props:Props){return <Collapse items={[{key:"lneg",label:<Space><FlaskConical size={18}/>LNEG shadow experiments</Space>,children:<Experiments {...props}/>}]} />;}

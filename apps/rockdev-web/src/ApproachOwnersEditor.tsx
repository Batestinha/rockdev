import {ApproachEditorSurface} from './workspace-approach-map.js';
import {useLanguage} from './language.js';
import {useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Select,Space,Typography} from 'antd';
import {approachLength,joinApproachCoordinates,type ApproachRecord,type ApproachSection,type ApproachOwnerContextSchema,
  type ApproachNetworkBindingSchema,type ApproachSegmentInputSchema,type ApproachPathInputSchema,
  type RockdevOfflineWorkspaceManifestV13,type RockdevOfflineApproachOperation,type RockdevMapCatalog,
  type RockdevSectorAccessPointRecordSchema} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import {loadUnifiedBrowse} from './place-api.js';
import {loadSharedPlaceAccess} from './shared-access-api.js';
import {ApproachDrawingEditor} from './ApproachDrawingEditor.js';
import type {ApproachDrawingHistory} from './approach-drawing.js';

type Choice={value:string;label:string};
type Owner={sectorId:string;pathId:string};
type Segment=z.infer<typeof ApproachSegmentInputSchema>;
type Path=z.infer<typeof ApproachPathInputSchema>;
type Context=z.infer<typeof ApproachOwnerContextSchema>;
type Entry=z.infer<typeof RockdevSectorAccessPointRecordSchema>;

export function SectorPicker({online,workspace,excluded,onChange}:{online:boolean;workspace?:RockdevOfflineWorkspaceManifestV13;
  excluded:string[];onChange:(id:string,label:string)=>void}) {
  const {t,tm}=useLanguage();
  const [q,setQuery]=useState(''),[choices,setChoices]=useState<Choice[]>([]),[cursor,setCursor]=useState<string|null>(null),
    [loading,setLoading]=useState(false),[error,setError]=useState<string>();
  const generation=useRef(0),request=useRef<AbortController|undefined>(undefined);
  const load=async(append=false)=>{
    request.current?.abort();const current=++generation.current,controller=new AbortController();request.current=controller;
    setLoading(true);setError(undefined);
    try {
      const result=await loadUnifiedBrowse({mode:'FLAT',kind:'SECTOR',q,limit:100,...(append&&cursor?{cursor}:{})},controller.signal);
      if(current!==generation.current)return;
      const next=result.nodes.filter(n=>n.kind==='SECTOR'&&n.placeId).map(n=>({value:n.placeId!,label:n.path.map(p=>p.name).join(' / ')}));
      setChoices(previous=>append?[...previous,...next.filter(n=>!previous.some(p=>p.value===n.value))]:next);setCursor(result.nextCursor);
    }catch(error){if(!controller.signal.aborted)setError(error instanceof Error?error.message:String(error));}
    finally{if(current===generation.current)setLoading(false);}
  };
  useEffect(()=>{
    if(!online)return;
    const timer=setTimeout(()=>void load(),200);
    return()=>{clearTimeout(timer);request.current?.abort();generation.current++;};
  },[online,q]);
  const options=online?choices:(workspace?.placeHierarchy.places.filter(p=>p.kind==='SECTOR').map(p=>({value:p.placeId,label:p.name}))??[]);
  return <Space direction="vertical" style={{width:'100%'}}>
    {error?<Alert type="error" message={tm(error)}/>:null}
    <Select<string|null> aria-label={t("Add owning Sector")} placeholder={t("Choose a Sector to add or replace")} showSearch filterOption={!online}
      optionFilterProp="label" value={null} loading={loading} style={{width:'100%'}} onSearch={setQuery}
      options={options.filter(c=>!excluded.includes(c.value))} onChange={value=>{if(value!==null)onChange(value,options.find(c=>c.value===value)!.label);}}/>
    {online&&cursor?<Button disabled={loading||choices.length>=500} onClick={()=>void load(true)}>
      {choices.length>=500 ? t("Narrow the Sector search") : t("More Sectors")}</Button>:null}
  </Space>;
}

/** Owner changes retain existing paths and ranks. A new owner gets a distinct
 * complete path that can reuse a contiguous prefix of an existing path. */
export function ApproachOwnersEditor({open,approach,contexts,online,workspace,catalog,network,radius,onRadiusSave,onSubmit,onClose}:{
  open:boolean;approach:ApproachRecord;contexts:Context[];online:boolean;workspace?:RockdevOfflineWorkspaceManifestV13;
  catalog?:RockdevMapCatalog;network:z.infer<typeof ApproachNetworkBindingSchema>|null;radius:number;
  onRadiusSave:(radius:number)=>Promise<void>;onSubmit:(operation:RockdevOfflineApproachOperation)=>Promise<unknown>;onClose:()=>void;
}) {
  const {t,tm}=useLanguage();
  const [owners,setOwners]=useState<Owner[]>(()=>approach.owners.map(o=>({sectorId:o.sectorId,pathId:o.pathId}))),
    [segments,setSegments]=useState<Segment[]>([]),[paths,setPaths]=useState<Path[]>([]),[labels,setLabels]=useState<Record<string,string>>({});
  const [sector,setSector]=useState<string>(),[entries,setEntries]=useState<Entry[]>([]),[entryId,setEntryId]=useState<string>(),
    [reusePath,setReusePath]=useState(approach.paths[0]!.pathId),[reuseCount,setReuseCount]=useState(0),[history,setHistory]=useState<ApproachDrawingHistory>();
  const [busy,setBusy]=useState(false),[loading,setLoading]=useState(false),[error,setError]=useState<string>();
  const allOwners=[...approach.owners.map(o=>({sectorId:o.sectorId,pathId:o.pathId})),...owners.filter(o=>!approach.owners.some(p=>p.sectorId===o.sectorId))];
  const ownerLabel=(id:string)=>labels[id]??workspace?.placeHierarchy.places.find(p=>p.placeId===id)?.name??`Sector ${id.slice(0,8)}`;
  useEffect(()=>{
    if(!sector)return;
    setEntries([]);setEntryId(undefined);setHistory(undefined);
    if(!online){setEntries(workspace?.access.entryPoints.filter(e=>e.sectorId===sector&&!e.tombstonedAt)??[]);return;}
    const controller=new AbortController();setLoading(true);setError(undefined);
    void loadSharedPlaceAccess(sector,controller.signal).then(value=>{if(!controller.signal.aborted)setEntries(value.accessPoints.filter(e=>!e.tombstonedAt));})
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));})
      .finally(()=>{if(!controller.signal.aborted)setLoading(false);});
    return()=>controller.abort();
  },[sector,online,workspace]);
  const prefix=approach.paths.find(p=>p.pathId===reusePath)!.segmentIds.slice(0,reuseCount),
    selectedEntry=entries.find(e=>e.accessPointId===entryId),start=prefix.length?
      approach.segments.find(s=>s.segmentId===prefix.at(-1))!.sections.at(-1)!.coordinates.at(-1)!:approach.paths[0]!.coordinates[0]!;
  const addPath=(sections:ApproachSection[])=>{
    if(!sector||!selectedEntry)throw Error('Choose this Sector’s named entry first.');
    const branch=sections.length?{segmentId:crypto.randomUUID(),sections}:undefined;
    const next:Path={pathId:crypto.randomUUID(),entryPointId:selectedEntry.accessPointId,
      segmentIds:[...prefix,...(branch?[branch.segmentId]:[])],notes:'',characteristics:[]};
    if(!next.segmentIds.length)throw Error('Draw a complete path before adding the owner.');
    if(branch)setSegments(current=>[...current,branch]);setPaths(current=>[...current,next]);
    setOwners(current=>[...current.filter(o=>o.sectorId!==sector),{sectorId:sector,pathId:next.pathId}]);
    setSector(undefined);setHistory(undefined);setError(undefined);
  };
  const save=async()=>{
    setBusy(true);setError(undefined);
    try {
      if(!owners.length)throw Error('Keep at least one owning Sector, or retire the approach.');
      const changed=approach.owners.filter(o=>!owners.some(n=>n.sectorId===o.sectorId&&n.pathId===o.pathId));
      const newPaths=paths.filter(p=>owners.some(o=>o.pathId===p.pathId)),ids=new Set(newPaths.flatMap(p=>p.segmentIds));
      await onSubmit({kind:'APPROACH_OWNERS',operationId:crypto.randomUUID(),observedAt:new Date().toISOString(),approachId:approach.approachId,
        expectedMembershipRevision:approach.membershipRevision,owners,newPaths,newSegments:segments.filter(s=>ids.has(s.segmentId)),
        sharedSegmentRevisions:approach.segments.filter(s=>ids.has(s.segmentId)).map(s=>({segmentId:s.segmentId,expectedRevision:s.revision})),
        ownerContext:contexts.filter(c=>c.approachId===approach.approachId&&changed.some(o=>o.pathId===c.pathId))});onClose();
    }catch(error){setError(error instanceof Error?error.message:String(error));}
    finally{setBusy(false);}
  };
  const unchanged=JSON.stringify(owners)===JSON.stringify(approach.owners.map(o=>({sectorId:o.sectorId,pathId:o.pathId})));
  return <ApproachEditorSurface open={open} title={t("Owning Sectors · {value1}", {value1: approach.name})} width="min(1100px, 96vw)" onCancel={onClose}
    onOk={()=>void save()} confirmLoading={busy} okText={t("Save owner membership")} okButtonProps={{disabled:unchanged||Boolean(sector)}}>
    <Space direction="vertical" style={{width:'100%'}}>
      {error?<Alert type="error" showIcon message={tm(error)}/>:null}
      <Typography.Paragraph>{t("Every owner has one complete path from the same parking to its named entry. Existing paths and preference tiers are retained.")}</Typography.Paragraph>
      {allOwners.map(o=><Checkbox key={o.sectorId} checked={owners.some(n=>n.sectorId===o.sectorId)} disabled={busy}
        onChange={e=>{setOwners(current=>e.target.checked?[...current.filter(n=>n.sectorId!==o.sectorId),o]:current.filter(n=>n.sectorId!==o.sectorId));}}>
        {ownerLabel(o.sectorId)}</Checkbox>)}
      <SectorPicker online={online} {...(workspace?{workspace}:{})} excluded={owners.map(o=>o.sectorId)}
        onChange={(id,label)=>{setSector(id);setLabels(current=>({...current,[id]:label}));setReuseCount(0);setHistory(undefined);}}/>
      {sector?<>
        <Typography.Title level={5}>{t("Complete path for {value1}", {value1: ownerLabel(sector)})}</Typography.Title>
        <Button onClick={()=>setSector(undefined)}>{t("Cancel added path")}</Button>
        <Select aria-label={t("New owner’s named entry")} placeholder={t("Choose a named entry")} loading={loading} value={entryId??null}
          style={{width:'100%'}} options={entries.map(e=>({value:e.accessPointId,label:e.name}))} onChange={value=>{setEntryId(value);setHistory(undefined);}}/>
        {!loading&&!entries.length?<Alert type="info" message={t("Create a named entry covered by this Sector, then return to add its path.")}/>:null}
        <Select aria-label={t("Path to reuse from parking")} value={reusePath} style={{width:'100%'}} options={approach.paths.map(p=>({value:p.pathId,
          label:t("Reuse {value1} path", {value1: ownerLabel(approach.owners.find(o=>o.pathId===p.pathId)!.sectorId)})}))} onChange={value=>{setReusePath(value);setReuseCount(0);setHistory(undefined);}}/>
        <Select aria-label={t("Reuse path through segment")} value={reuseCount} style={{width:'100%'}} options={[
          {value:0,label:t("Draw from parking")},...approach.paths.find(p=>p.pathId===reusePath)!.segmentIds.map((id,i)=>({value:i+1,
            label:t("Reuse through segment {value1} · {value2} m", {value1: i+1, value2: Math.round(approachLength(joinApproachCoordinates(approach.segments.find(s=>s.segmentId===id)!.sections.map(s=>s.coordinates))))})}))]}
          onChange={value=>{setReuseCount(value);setHistory(undefined);}}/>
        {selectedEntry&&start[0]===selectedEntry.location.coordinates[0]&&start[1]===selectedEntry.location.coordinates[1]&&prefix.length?
          <Button onClick={()=>addPath([])}>{t("Use complete shared path")}</Button>:selectedEntry?
          <ApproachDrawingEditor key={`${sector}:${entryId}:${reusePath}:${reuseCount}`} online={online} network={network} {...(catalog?{catalog}:{})}
            start={start} end={selectedEntry.location.coordinates} initialRadius={radius} {...(history?{initialHistory:history}:{})}
            onHistory={setHistory} onRadiusSave={onRadiusSave} onSave={async sections=>addPath(sections)}/>:null}
      </>:null}
    </Space>
  </ApproachEditorSurface>;
}

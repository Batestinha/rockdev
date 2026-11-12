import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Input,InputNumber,Segmented,Select,Space,Typography} from 'antd';
import {Crosshair} from 'lucide-react';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {canonicalValue} from '@topomare/rockexplorer/climbing/record-state';
import type {ClimbingRecord} from '@topomare/rockexplorer/climbing/model';
import {loadRopedRecord,saveRopedBatch} from './roped-api.js';
import {ropedEditorBatch} from './roped-editor-batch.js';
import {loadParentCandidates} from './place-api.js';
import type {RockdevParentCandidatesResponse} from './current-places.js';
import {editableOutline,outlineSections,ropedPlaceSpatial,ropedSpatialChanged,type RopedMapKind} from './roped-place-spatial.js';
import {WorkspacePanel} from './WorkspacePanel.js';
import type {WorkspaceMapEditing} from './workspace-map-editing.js';
import {useLanguage} from './language.js';

type Coordinate=[number,number];
export type RopedPlaceIntent={mode:'CREATE';kind:RopedMapKind;parentContextId?:string|undefined;coordinate?:Coordinate|undefined}|
  {mode:'EDIT';kind:RopedMapKind;id:string;name:string};
type Tool='POSITION'|'OUTLINE'|'MOVE'|'PAN';

/** Map-first placement of a cliff or a route: the point (a cliff's position, a route's start), its uncertainty and,
 * for a cliff, an optional outline of the face. A new record is created through the same roped batch the route
 * editor uses; an existing one changes only its spatial evidence, against its current revision. */
export function RopedPlaceEditor({intent,open,online,onMapChange,onClose,onDone}:{intent:RopedPlaceIntent;open:boolean;online:boolean;
  onMapChange:(state:WorkspaceMapEditing|undefined)=>void;onClose:()=>void;onDone:(result?:{id:string;kind:RopedMapKind;created:boolean;notice:string})=>void}){
  const {t,tm}=useLanguage(),cliff=intent.kind==='CLIFF';
  const [record,setRecord]=useState<ClimbingRecord>();
  const [name,setName]=useState('');
  const [point,setPoint]=useState<Coordinate|null>(intent.mode==='CREATE'?intent.coordinate??null:null);
  const [uncertainty,setUncertainty]=useState<number|null>(null);
  const [gps,setGps]=useState<{observedAt:string}>();
  const [outline,setOutline]=useState<Coordinate[]>([]);
  const [selectedVertex,setSelectedVertex]=useState<number>();
  const [tool,setTool]=useState<Tool>('POSITION');
  const [candidates,setCandidates]=useState<RockdevParentCandidatesResponse>();
  const [parentId,setParentId]=useState<string|undefined>(intent.mode==='CREATE'?intent.parentContextId:undefined);
  const [busy,setBusy]=useState(false),[locating,setLocating]=useState(false),[error,setError]=useState<string>();
  const pending=useRef<{payload:string;mutationId:string}|undefined>(undefined);
  // One permanent identity per new record and one observation time per placed point keep a retried save identical.
  const createId=useRef(crypto.randomUUID()),observedAt=useRef<string|undefined>(undefined);
  useEffect(()=>{observedAt.current=undefined;},[point]);
  const editId=intent.mode==='EDIT'?intent.id:undefined;

  useEffect(()=>{if(!editId)return;const controller=new AbortController();setError(undefined);
    void loadRopedRecord(editId,controller.signal).then(current=>{if(controller.signal.aborted)return;setRecord(current);
      setPoint(current.spatial.point?[current.spatial.point.coordinates[0],current.spatial.point.coordinates[1]]:null);
      setUncertainty(current.spatial.horizontalUncertaintyMetres);setOutline(editableOutline(current.spatial.footprint));})
      .catch(e=>{if(!controller.signal.aborted)setError(e instanceof Error?e.message:String(e));});
    return()=>controller.abort();},[editId]);

  // Parents follow the placed point: a cliff belongs to a sector, a route to a cliff or a sector.
  const longitude=point?.[0],latitude=point?.[1],contextId=intent.mode==='CREATE'?intent.parentContextId:undefined;
  useEffect(()=>{
    if(intent.mode!=='CREATE'||!online||longitude===undefined||latitude===undefined){setCandidates(undefined);return;}
    const controller=new AbortController();
    const timer=window.setTimeout(()=>{void loadParentCandidates({kind:intent.kind,longitude,latitude,...(contextId?{selectedParentPlaceId:contextId}:{})},controller.signal)
      .then(response=>{if(controller.signal.aborted)return;setCandidates(response);
        setParentId(current=>current&&response.candidates.some(c=>c.placeId===current)?current:response.recommendation?.parentPlaceId);})
      .catch(e=>{if(!controller.signal.aborted){setCandidates(undefined);setError(e instanceof Error?e.message:String(e));}});},180);
    return()=>{window.clearTimeout(timer);controller.abort();};
  },[intent.mode,intent.kind,online,longitude,latitude,contextId]);

  const pick=useCallback((lng:number,lat:number)=>{
    if(busy||locating)return;const coordinate:Coordinate=[lng,lat];
    if(tool==='POSITION'){setPoint(coordinate);setGps(undefined);}
    else if(tool==='OUTLINE')setOutline(rows=>rows.length<2000?[...rows,coordinate]:rows);
    else if(tool==='MOVE'&&selectedVertex!==undefined)setOutline(rows=>rows.map((row,index)=>index===selectedVertex?coordinate:row));
  },[busy,locating,tool,selectedVertex]);
  const draft=useMemo(()=>cliff&&outline.length?{vertices:outline,...(selectedVertex!==undefined?{selectedVertex}:{})}:undefined,[cliff,outline,selectedVertex]);
  const [frameKey,setFrameKey]=useState(()=>Date.now());
  const frame=useMemo(()=>({key:frameKey,coordinates:[...outline,...(point?[point]:[])]}),[frameKey,outline,point]);
  useEffect(()=>{onMapChange(open?{coordinatePicking:tool!=='PAN'&&!busy&&!locating,onCoordinatePick:pick,
    ...(point?{marker:point}:{}),...(draft?{geometryDraft:draft}:{}),...(frame.coordinates.length?{geometryFrame:frame}:{})}:undefined);
    return()=>onMapChange(undefined);},[open,tool,busy,locating,pick,point,draft,frame,onMapChange]);

  const locate=()=>{
    if(!navigator.geolocation){setError('This browser does not provide GPS. Enter the coordinates or use the map.');return;}
    setLocating(true);setError(undefined);
    navigator.geolocation.getCurrentPosition(position=>{setLocating(false);
      setPoint([position.coords.longitude,position.coords.latitude]);setUncertainty(Math.round(position.coords.accuracy*10)/10);
      setGps({observedAt:new Date(position.timestamp).toISOString()});setFrameKey(Date.now());},
    failure=>{setLocating(false);setError(`GPS unavailable: ${failure.message}. You can enter a manual position.`);},
    {enableHighAccuracy:true,maximumAge:0,timeout:20_000});
  };

  const save=async()=>{
    if(busy)return;setBusy(true);setError(undefined);
    try{
      if(!online)throw new Error('Connect to save this position');
      const spatial=(base:ClimbingRecord['spatial']['footprint'])=>ropedPlaceSpatial({kind:intent.kind,point,uncertaintyMetres:uncertainty,
        method:gps?'GPS':'MANUAL',observedAt:gps?.observedAt??(observedAt.current??=new Date().toISOString()),outline,base});
      let batch;
      if(intent.mode==='CREATE'){
        const parent=candidates?.candidates.find(c=>c.placeId===parentId);
        if(!parent)throw new Error(intent.kind==='CLIFF'?'Choose the sector this cliff belongs to':'Choose the cliff or sector this route belongs to');
        const id=createId.current,fallback=t(intent.kind==='CLIFF'?'New cliff':'New route');
        const created={...ropedCreationRecord(id,intent.kind,parent.placeId,name.trim()||fallback),spatial:spatial(null)};
        batch=ropedEditorBatch([{record:created,original:null}],crypto.randomUUID());
        batch.reason=intent.kind==='CLIFF'?'Add a cliff from the map':'Add a route from the map';
      }else{
        const current=await loadRopedRecord(intent.id);
        if(record&&current.revision!==record.revision){setRecord(current);throw new Error('This record changed. Reload before saving.');}
        const next=spatial(current.spatial.footprint);
        if(!ropedSpatialChanged(current.spatial,next)){onDone({id:current.id,kind:intent.kind,created:false,notice:'Position unchanged.'});return;}
        batch=ropedEditorBatch([{record:{...current,spatial:next},original:current}],crypto.randomUUID());
        batch.reason=intent.kind==='CLIFF'?'Position a cliff on the map':'Position a route start on the map';
      }
      // A retried save keeps its mutation identity, so a lost acknowledgement never creates a second record.
      const payload=canonicalValue(batch.commands);
      if(pending.current?.payload===payload)batch.mutationId=pending.current.mutationId;else pending.current={payload,mutationId:batch.mutationId};
      const receipt=await saveRopedBatch(batch),saved=receipt.records[0]!;pending.current=undefined;
      onDone({id:saved.id,kind:intent.kind,created:intent.mode==='CREATE',notice:intent.mode==='CREATE'?
        (intent.kind==='CLIFF'?'Cliff created. It stays private until you change its visibility.':'Route created. Fill in its grade and pitches.'):
        receipt.replayed?'The previously saved position was recovered.':'Position saved.'});
    }catch(caught){setError(caught instanceof Error?caught.message:'Could not save this position');}
    finally{setBusy(false);}
  };

  const title=intent.mode==='CREATE'?t(cliff?'Add cliff':'Add route'):t('Position {value1}',{value1:intent.name});
  const sections=record?outlineSections(record.spatial.footprint):0;
  return <WorkspacePanel title={title} open={open} onClose={()=>{if(!busy)onClose();}}>
    <Space direction="vertical" size="middle" style={{width:'100%'}}>
      {error?<Alert type="error" message={tm(error)}/>:null}
      {intent.mode==='CREATE'?<Input aria-label={t('Name')} placeholder={t(cliff?'New cliff':'New route')} maxLength={240} value={name} disabled={busy} onChange={e=>setName(e.target.value)}/>:null}
      <Typography.Paragraph>{t(cliff?'Click the map to place the cliff, then optionally outline its face. You can also enter coordinates or capture a GPS fix.'
        :'Click the map where the route starts. You can also enter coordinates or capture a GPS fix.')}</Typography.Paragraph>
      {cliff?<Segmented value={tool} disabled={busy} onChange={value=>setTool(value as Tool)} options={[{value:'POSITION',label:t('Set position')},
        {value:'OUTLINE',label:t('Add outline vertices')},{value:'MOVE',label:t('Move vertex')},{value:'PAN',label:t('Pan map')}]}/>:null}
      <Space wrap>
        <label>{t('Latitude')}<InputNumber<number> aria-label={t('Latitude')} min={-90} max={90} value={point?.[1]??null} disabled={busy||locating}
          onChange={value=>{setGps(undefined);setPoint(value===null?null:[point?.[0]??0,value]);}}/></label>
        <label>{t('Longitude')}<InputNumber<number> aria-label={t('Longitude')} min={-180} max={180} value={point?.[0]??null} disabled={busy||locating}
          onChange={value=>{setGps(undefined);setPoint(value===null?null:[value,point?.[1]??0]);}}/></label>
      </Space>
      <Space wrap><Button icon={<Crosshair size={16}/>} loading={locating} disabled={busy} onClick={locate}>{t('Capture GPS position')}</Button>
        <label>{t('Position uncertainty (metres)')}<InputNumber<number> aria-label={t('Position uncertainty (metres)')} min={0} max={20000} value={uncertainty}
          disabled={busy||locating} onChange={setUncertainty}/></label></Space>
      {cliff?<>
        <Space wrap>
          <Typography.Text>{outline.length?t('{value1} vertices',{value1:outline.length}):t('No outline (optional)')}</Typography.Text>
          <Button disabled={!outline.length||busy} onClick={()=>{setOutline(rows=>rows.slice(0,-1));setSelectedVertex(undefined);}}>{t('Remove last vertex')}</Button>
          <Button disabled={!outline.length||busy} onClick={()=>{setOutline([]);setSelectedVertex(undefined);}}>{t('Clear outline')}</Button>
        </Space>
        {outline.length?<Select aria-label={t('Outline vertex')} placeholder={t('Select a vertex')} value={selectedVertex} style={{minWidth:200}} disabled={busy}
          options={outline.map((p,index)=>({value:index,label:t('Vertex {value1}: {value2}, {value3}',{value1:index+1,value2:p[1].toFixed(6),value3:p[0].toFixed(6)})}))}
          onChange={index=>{setSelectedVertex(index);setTool('MOVE');}}/>:null}
        {sections>1?<Alert type="info" showIcon message={t('Only the first outline section is edited here; the others are kept.')}/>:null}
      </>:null}
      {intent.mode==='CREATE'?<Select aria-label={t(cliff?'Sector':'Cliff or sector')} placeholder={t(point?(cliff?'Choose the sector':'Choose the cliff or sector'):'Place the position first')}
        value={parentId} disabled={busy||!candidates} style={{width:'100%'}} showSearch optionFilterProp="label"
        options={(candidates?.candidates??[]).map(c=>({value:c.placeId,label:`${c.breadcrumbs.map(b=>b.name).join(' › ')}${c.containmentStatus==='COVERS'?'':c.distanceMetres!==null?` · ${Math.round(c.distanceMetres)} m`:''}`}))}
        onChange={setParentId}/>:null}
      <Space wrap>
        <Button type="primary" loading={busy} disabled={!online||!point||intent.mode==='EDIT'&&!record} onClick={()=>void save()}>
          {t(intent.mode==='CREATE'?(cliff?'Create cliff':'Create route'):'Save position')}</Button>
        <Button disabled={!frame.coordinates.length} onClick={()=>setFrameKey(Date.now())}>{t('Fit on map')}</Button>
        <Button disabled={busy} onClick={()=>onDone()}>{t('Discard draft')}</Button>
      </Space>
    </Space>
  </WorkspacePanel>;
}

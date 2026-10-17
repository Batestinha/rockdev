import {useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Card,Input,Modal,Select,Space,Switch,Tag,Typography} from 'antd';
import {Pencil,Undo2,Redo2,Trash2,Download,Route} from 'lucide-react';
import {OUTDOOR_DIFFICULTIES,approachLength,type TrailCoordinate,type TrailRecord} from '@topomare/rockdev-contracts';
import {WorkspacePanel} from './WorkspacePanel.js';
import {useLanguage} from './language.js';
import {changeTrailDrawing,trailAdd,trailInsert,trailMove,trailRemove,trailUndo,trailRedo,trailDrawingCoordinates} from './trail-drawing.js';
import {trailColor} from './trail-map.js';
import type {AuthoredTrailsModel} from './use-authored-trails.js';
import type {WorkspaceMapEditing} from './workspace-map-editing.js';

export function TrailLegend({model,onOpen}:{model:AuthoredTrailsModel;onOpen:()=>void}){
  const {t}=useLanguage();return <>
    <div className="map-tool-toggle"><Typography.Text>{t('Rockdev trails')}</Typography.Text>
      <Switch aria-label={t('Show Rockdev trails')} checked={model.enabled} onChange={model.toggle}/></div>
    <div className="legend-row"><span className="legend-line" style={{borderColor:trailColor(null),borderTopStyle:'dashed'}}/>{t('Drawn in Rockdev · colour indicates difficulty')}</div>
    <Button type="link" size="small" onClick={onOpen}>{t('Browse Rockdev trails')}</Button>
  </>;
}
function TrailComparison({label,record}:{label:string;record:TrailRecord}){
  const {t}=useLanguage();return <div><strong>{t(label)}</strong><p>{record.name} · {record.difficulty??t('Difficulty unknown')} · {Math.round(record.distanceMetres)} m</p>
    <p>{record.notes||t('No notes')}</p></div>;
}
export function TrailPanel({model,canEdit,onMapChange,onOpenOffline,visible=true}:{model:AuthoredTrailsModel;canEdit:boolean;
  onMapChange:(value:WorkspaceMapEditing|undefined)=>void;onOpenOffline:()=>void;visible?:boolean}){
  const {t,tm}=useLanguage(),draft=model.draft;
  const [vertex,setVertex]=useState(0),[insert,setInsert]=useState(false),[frame,setFrame]=useState<WorkspaceMapEditing['geometryFrame']>();
  const current=useRef({model,vertex,insert});current.current={model,vertex,insert};
  const editing=model.open&&visible&&model.editing&&!!draft;
  const signature=JSON.stringify({drawing:editing?draft?.history.present:undefined,conflict:model.conflict?.current,base:model.conflict?draft?.base:undefined});
  const state=useMemo(()=>JSON.parse(signature) as {drawing?:{coordinates:TrailCoordinate[];closed:boolean};conflict?:TrailRecord;base?:TrailRecord},[signature]);
  useEffect(()=>{
    if(!editing||!state.drawing){onMapChange(model.open&&visible&&frame?{coordinatePicking:false,onCoordinatePick:()=>undefined,geometryFrame:frame}:undefined);return;}
    const coordinates=trailDrawingCoordinates(state.drawing),features:GeoJSON.Feature[]=[];
    if(coordinates.length>=2)features.push({type:'Feature',geometry:{type:'LineString',coordinates},properties:{kind:'section',mode:'FREE'}});
    for(const record of [state.base,state.conflict])if(record)features.push({type:'Feature',geometry:record.geometry,properties:{kind:'candidate'}});
    onMapChange({coordinatePicking:true,onCoordinatePick:(lng,lat)=>{
      const {model:m,vertex:index,insert:inserting}=current.current;if(!m.draft)return;
      const selected=Math.min(index,m.draft.history.present.coordinates.length-1);
      m.changeDraft(d=>({...d,history:inserting?trailInsert(d.history,selected+1,[lng,lat]):trailAdd(d.history,[lng,lat])}));
      setVertex(inserting?selected+1:m.draft.history.present.coordinates.length);setInsert(false);
    },trailDraft:{data:{type:'FeatureCollection',features},vertices:state.drawing.coordinates.map((coordinate,index)=>({id:`trail:${index}`,coordinate,
      label:t('Trail vertex {number}: drag or use arrow keys',{number:index+1}),text:String(index+1),
      selected:index===Math.min(vertex,state.drawing!.coordinates.length-1),drag:{section:0,vertex:index}})),
      onSelectVertex:setVertex,onDrag:(_section,index,coordinate)=>{const m=current.current.model;if(m.draft)m.changeDraft(d=>({...d,history:trailMove(d.history,index,coordinate)}));}},
      ...(frame?{geometryFrame:frame}:{})});
  },[editing,state,frame,onMapChange,t,model.open,visible,vertex]);
  useEffect(()=>()=>onMapChange(undefined),[onMapChange]);
  const locate=(record?:TrailRecord)=>{const coordinates=record?.geometry.coordinates??(draft?trailDrawingCoordinates(draft.history.present):[]);
    if(coordinates.length)setFrame({key:Date.now(),coordinates});};
  const attempt=(action:()=>Promise<unknown>)=>{void action();};
  const confirmDiscard=()=>Modal.confirm({title:t('Discard this trail drawing?'),content:t('Saved trails and earlier sync receipts are retained.'),
    okText:t('Discard drawing'),cancelText:t('Keep drawing'),onOk:model.discard});
  return <WorkspacePanel open={model.open&&visible} title={t(model.editing?'Draw trail':'Rockdev trails')} onClose={()=>{model.setOpen(false);model.setEditing(false);}}>
    <div className="site-detail-stack" style={{display:'flex',flexDirection:'column',gap:12}}>
      {model.error?<Alert type="error" message={tm(model.error)}/>:null}
      {model.notice?<Alert type="info" role="status" message={tm(model.notice)}/>:null}
      {editing&&draft?<>
        <Typography.Text>{t('Click points along the trail in order. Each new point joins the previous one automatically.')}</Typography.Text>
        <Typography.Text type="secondary">{t('Drag a numbered point to adjust the trail. Use Close loop only to connect the last point back to point 1.')}</Typography.Text>
        <label>{t('Trail name')}<Input aria-label={t('Trail name')} maxLength={240} value={draft.name} onChange={event=>model.changeDraft(d=>({...d,name:event.target.value}))}/></label>
        <label>{t('Difficulty')}<Select aria-label={t('Trail difficulty')} style={{width:'100%'}} allowClear value={draft.difficulty??undefined}
          placeholder={t('Difficulty unknown')} onChange={value=>model.changeDraft(d=>({...d,difficulty:value??null}))}
          options={OUTDOOR_DIFFICULTIES.map(value=>({value:`T${value.grade}` as NonNullable<TrailRecord['difficulty']>,label:t(value.label)}))}/></label>
        <label>{t('Notes')}<Input.TextArea aria-label={t('Trail notes')} maxLength={10000} rows={3} value={draft.notes} onChange={event=>model.changeDraft(d=>({...d,notes:event.target.value}))}/></label>
        <Space wrap><Button icon={<Undo2 size={15}/>} disabled={!draft.history.past.length} onClick={()=>model.changeDraft(d=>({...d,history:trailUndo(d.history)}))}>{t('Undo')}</Button>
          <Button icon={<Redo2 size={15}/>} disabled={!draft.history.future.length} onClick={()=>model.changeDraft(d=>({...d,history:trailRedo(d.history)}))}>{t('Redo')}</Button>
          <Button disabled={draft.history.present.coordinates.length<3} onClick={()=>model.changeDraft(d=>({...d,
            history:changeTrailDrawing(d.history,value=>{value.closed=!value.closed;})}))}>{t(draft.history.present.closed?'Open loop':'Close loop')}</Button>
          <Button disabled={!draft.history.present.coordinates.length} onClick={()=>locate()}>{t('Locate trail')}</Button></Space>
        {draft.history.present.coordinates.length?<Space wrap>
          <Select aria-label={t('Selected trail vertex')} value={Math.min(vertex,draft.history.present.coordinates.length-1)} style={{minWidth:145}}
            onChange={setVertex} options={draft.history.present.coordinates.map((_point,index)=>({value:index,label:t('Point {number}',{number:index+1})}))}/>
          <Button onClick={()=>{setVertex(Math.min(vertex,draft.history.present.coordinates.length-1));setInsert(value=>!value);}} type={insert?'primary':'default'}>{t(insert?'Cancel insert':'Insert after point {number}',{number:Math.min(vertex,draft.history.present.coordinates.length-1)+1})}</Button>
          <Button icon={<Trash2 size={14}/>} onClick={()=>model.changeDraft(d=>({...d,history:trailRemove(d.history,Math.min(vertex,d.history.present.coordinates.length-1))}))}>{t('Remove point')}</Button>
        </Space>:null}
        {insert?<Typography.Text role="status">{t('Click the map to insert a point after point {number}.',{number:Math.min(vertex,draft.history.present.coordinates.length-1)+1})}</Typography.Text>:null}
        <Typography.Text>{Math.round(approachLength(trailDrawingCoordinates(draft.history.present)))} m · {draft.history.present.coordinates.length} {t('points')}</Typography.Text>
        <Tag>{t(model.draftSaved?'Draft saved on this device':'Draft')}</Tag>
        {!model.unlocked?<Alert type="info" message={t('Unlock offline storage to retain unfinished drawings on this device.')}
          action={<Button onClick={onOpenOffline}>{t('Offline & Sync')}</Button>}/>:null}
        {model.conflict?<Card size="small" title={t('Compare trail changes')}>
          {draft.base?<TrailComparison label="Original trail" record={draft.base}/>:null}
          <TrailComparison label="Current trail" record={model.conflict.current}/>
          <div><strong>{t('Your drawing')}</strong><p>{draft.name} · {draft.difficulty??t('Difficulty unknown')} · {Math.round(approachLength(trailDrawingCoordinates(draft.history.present)))} m</p><p>{draft.notes}</p></div>
          <Typography.Paragraph>{t('Your drawing is green; comparison paths are amber. Saving requires the current revision.')}</Typography.Paragraph>
          <Space wrap><Button disabled={!!model.conflict.current.retiredAt||!model.online} onClick={model.acceptCurrentBase}>{t('Use current revision for my drawing')}</Button>
            <Button onClick={()=>attempt(model.saveAsNew)}>{t('Save as a new trail')}</Button></Space>
        </Card>:null}
        {!draft.name.trim()?<Typography.Text role="status">{t('Enter a trail name to enable Save trail.')}</Typography.Text>:
          draft.history.present.coordinates.length<2?<Typography.Text role="status">{t('Add at least two points to enable Save trail.')}</Typography.Text>:null}
        <Space wrap><Button type="primary" disabled={!canEdit||!draft.name.trim()||draft.history.present.coordinates.length<2||!!model.conflict} loading={model.busy}
          onClick={()=>attempt(model.save)}>{t(model.online?'Save trail':'Save on this device')}</Button>
          <Button onClick={()=>model.setEditing(false)}>{t('Close drawing')}</Button>
          <Button danger onClick={confirmDiscard}>{t('Discard drawing')}</Button></Space>
      </>:<>
        <Space wrap>{canEdit?<Button type="primary" icon={<Pencil size={15}/>} onClick={model.begin}>{t(draft?'Resume drawing':'Draw trail')}</Button>:null}
          <Button onClick={model.refresh}>{t('Refresh')}</Button>
          <Button disabled={!model.online||!model.unlocked||!model.items.length} loading={model.busy} icon={<Download size={14}/>}
            onClick={()=>attempt(()=>model.download(model.items.map(item=>item.record.trailId)))}>{t('Save selection offline')}</Button></Space>
        <Input.Search aria-label={t('Search trails')} placeholder={t(model.online?'Search trails':'Search saved trails')} value={model.search} onChange={event=>model.setSearch(event.target.value)}/>
        {model.limited||model.searchLimited?<Alert type="info" message={t('More trails are available. Zoom in or narrow the search.')}/>:null}
        {model.selected?<Card size="small" title={model.selected.record.name}>
          <p>{t('Drawn in Rockdev')} · {model.selected.record.difficulty??t('Difficulty unknown')} · {Math.round(model.selected.record.distanceMetres)} m</p>
          <Typography.Paragraph>{model.selected.record.notes}</Typography.Paragraph>
          <Tag>{t(model.selected.status==='LOCAL'?'Saved on this device':model.selected.status==='REVIEW'?'Needs review':'Synced')}</Tag>
          {model.selected.record.retiredAt?<Tag>{t('Retired')}</Tag>:null}
          <Space wrap><Button onClick={()=>locate(model.selected!.record)}>{t('Locate trail')}</Button>
            {canEdit&&!model.selected.record.retiredAt?<Button icon={<Pencil size={14}/>} onClick={()=>model.edit(model.selected!)}>{t('Edit trail')}</Button>:null}
            {model.selected.status==='REVIEW'?<Button onClick={()=>attempt(()=>model.review(model.selected!))}>{t('Review changes')}</Button>:null}
            <Button disabled={!model.online||!model.unlocked} onClick={()=>attempt(()=>model.download([model.selected!.record.trailId]))}>{t('Save trail offline')}</Button>
            {canEdit&&!model.selected.record.retiredAt?<Button danger disabled={model.busy} onClick={()=>Modal.confirm({title:t('Retire this trail?'),
              content:t('Its revisions and sync receipts remain in history.'),okText:t('Retire'),onOk:()=>model.retire(model.selected!)})}>{t('Retire')}</Button>:null}</Space>
        </Card>:null}
        {model.items.map(item=><Button key={item.record.trailId} className="map-hit-choice" onClick={()=>model.inspect(item.record.trailId)} icon={<Route size={16} color={trailColor(item.record.difficulty)}/>}>
          <strong>{item.record.name}</strong><span>{item.record.difficulty??t('Difficulty unknown')} · {Math.round(item.record.distanceMetres)} m · {t(item.status==='LOCAL'?'Saved on this device':item.status==='REVIEW'?'Needs review':'Synced')}</span></Button>)}
        {!model.items.length?<Typography.Text>{t('No trails in this view. Draw a trail or search by name.')}</Typography.Text>:null}
      </>}
    </div>
  </WorkspacePanel>;
}

import {OsmContributionPanel} from './OsmContributionPanel.js';
import {ApproachDrawingEditor} from './ApproachDrawingEditor.js';
import {PathAuthoringContext} from './path-authoring-context.js';
import {WorkspaceApproachMapContext} from './workspace-approach-map.js';
import type {ApproachDrawingHistory} from './approach-drawing.js';
import {useContext,useCallback,useEffect,useMemo,useRef,useState,type ReactNode} from 'react';
import {Alert,Button,Card,Checkbox,Input,Modal,Select,Segmented,Space,Switch,Tag,Typography} from 'antd';
import {GitBranch,GitMerge,Pencil,Undo2,Redo2,Trash2,Download,Route,Split} from 'lucide-react';
import {OUTDOOR_DIFFICULTIES,approachLength,trailLines,type TrailCoordinate,type TrailRecord} from '@topomare/rockdev-contracts';
import {WorkspacePanel} from './WorkspacePanel.js';
import {useLanguage} from './language.js';
import {changeTrailDrawing,trailAdd,trailInsert,trailMove,trailRemove,trailUndo,trailRedo,trailDrawingCoordinates,nearestTrailBranch,nearestTrailVertex,touchingTrails} from './trail-drawing.js';
import {trailColor} from './trail-map.js';
import type {AuthoredTrailsModel} from './use-authored-trails.js';
import type {WorkspaceMapEditing} from './workspace-map-editing.js';

export function TrailLegend({model,onOpen}:{model:AuthoredTrailsModel;onOpen:()=>void}){
  const {t}=useLanguage();return <>
    <div className="map-tool-toggle"><Typography.Text>{t('Rockdev trails')}</Typography.Text>
      <Switch aria-label={t('Show Rockdev trails')} checked={model.enabled} onChange={model.toggle}/></div>
    <Button type="link" size="small" onClick={onOpen}>{t('Browse Rockdev trails')}</Button>
  </>;
}
function TrailComparison({label,record}:{label:string;record:TrailRecord}){
  const {t}=useLanguage();return <div><strong>{t(label)}</strong><p>{record.name||t('Unnamed trail')} · {record.difficulty??t('Difficulty unknown')} · {Math.round(record.distanceMetres)} m</p>
    <p>{record.notes||t('No notes')}</p></div>;
}
const hiddenPathMap=()=>undefined;
export function TrailPanel({model,canEdit,onMapChange,onOpenOffline,visible=true,view,onView,approaches,sectorName,approachSelector,returnTo}:{model:AuthoredTrailsModel;canEdit:boolean;
  onMapChange:(value:WorkspaceMapEditing|undefined)=>void;onOpenOffline:()=>void;visible?:boolean;
  view:'trails'|'approaches'|'osm';onView:(view:'trails'|'approaches'|'osm')=>void;approaches?:ReactNode;sectorName?:string;approachSelector?:ReactNode;
  /** The place the task was opened from; Back returns there instead of switching sibling views. */
  returnTo?:{label:string;onReturn:()=>void}}){
  const {t,tm}=useLanguage(),draft=model.draft,authoring=useContext(PathAuthoringContext);
  // OSM loads only once visited, then stays mounted so its unsaved work survives view switches.
  const [osmVisited,setOsmVisited]=useState(view==='osm');useEffect(()=>{if(view==='osm')setOsmVisited(true);},[view]);
  const [vertex,setVertex]=useState(0),[insert,setInsert]=useState(false),[frame,setFrame]=useState<WorkspaceMapEditing['geometryFrame']>();
  const current=useRef({model,vertex,insert});current.current={model,vertex,insert};
  const editing=model.open&&visible&&view==='trails'&&model.editing&&!!draft;
  const onPathMap=useCallback((value:WorkspaceMapEditing|undefined)=>onMapChange(value?(()=>{const {approachDraft,...rest}=value;return {...rest,...(approachDraft?{trailDraft:approachDraft}:{})};})():undefined),[onMapChange]);
  // A new trail whose first point lands on an existing trail is most likely a branch of it: ask once.
  const asked=useRef<string|undefined>(undefined);
  const onHistory=useCallback((history:ApproachDrawingHistory)=>{
    const m=current.current.model;if(!m.draft)return;
    const coordinates=[...history.present.sections.flatMap(s=>s.coordinates),...history.present.anchors];
    m.changeDraft(d=>({...d,pathHistory:history,history:{...d.history,present:{coordinates,closed:false}}}));
    const first=history.present.anchors[0];
    if(m.draft.base||m.draft.branchFrom||asked.current===m.draft.trailId||history.present.sections.length||history.present.anchors.length!==1||!first)return;
    for(const item of m.allRecords){const from=item.record.sections&&!item.record.retiredAt?nearestTrailVertex(item.record,first,15):undefined;if(!from)continue;
      asked.current=m.draft.trailId;const name=item.record.name||t('Unnamed trail');
      Modal.confirm({title:t('Branch of «{name}» or a new trail?',{name}),content:t('You started drawing on «{name}». A branch becomes part of that trail.',{name}),
        okText:t('Draw a branch'),cancelText:t('New trail'),onOk:()=>m.branchInstead(item,from)});
      return;}
  },[t]);
  // While choosing where a branch starts, the next map tap picks the nearest point of the selected trail.
  const [branchPicking,setBranchPicking]=useState(false),[separating,setSeparating]=useState(false),[joining,setJoining]=useState<string[]>();
  useEffect(()=>{if(editing||branchPicking)return;onMapChange(model.open&&visible&&frame?{coordinatePicking:false,onCoordinatePick:()=>undefined,geometryFrame:frame}:undefined);},[editing,branchPicking,model.open,visible,frame,onMapChange]);
  useEffect(()=>{const selected=model.selected;if(!branchPicking||!selected)return;
    onMapChange({coordinatePicking:true,onCoordinatePick:(longitude,latitude)=>{const from=nearestTrailVertex(selected.record,[longitude,latitude]);
      if(!from)return;setBranchPicking(false);model.branch(selected,from);}});},[branchPicking,model.selected,onMapChange]);
  useEffect(()=>{const selected=model.selected;if(!separating||!selected)return;
    onMapChange({coordinatePicking:true,onCoordinatePick:(longitude,latitude)=>{const ids=nearestTrailBranch(selected.record,[longitude,latitude]);
      if(!ids)return;setSeparating(false);Modal.confirm({title:t('Separate this branch into its own trail?'),content:t('The branch gets its own automatic name. Both trails keep their history.'),
        okText:t('Separate branch'),cancelText:t('Cancel'),onOk:()=>model.split(selected.record,ids)});}});},[separating,model.selected,onMapChange,t]);
  useEffect(()=>{setSeparating(false);setJoining(undefined);setBranchPicking(false);},[model.selected?.record.trailId]);
  const touching=useMemo(()=>model.selected&&joining?touchingTrails(model.selected.record,model.allRecords.map(item=>item.record)):[],[model.selected,joining,model.allRecords]);
  useEffect(()=>()=>onMapChange(undefined),[onMapChange]);
  const locate=(record?:TrailRecord)=>{const coordinates=record?trailLines(record.geometry).flat():draft?trailDrawingCoordinates(draft.history.present):[];
    if(coordinates.length)setFrame({key:Date.now(),coordinates});};
  const attempt=(action:()=>Promise<unknown>)=>{void action();};
  const confirmDiscard=()=>Modal.confirm({title:t('Discard this trail drawing?'),content:t('Saved trails and earlier sync receipts are retained.'),
    okText:t('Discard drawing'),cancelText:t('Keep drawing'),onOk:model.discard});
  return <WorkspacePanel open={model.open&&visible} title={t('Paths')} {...(!model.editing&&returnTo?{backLabel:returnTo.label}:{})} {...(model.editing||returnTo?{onBack:()=>{if(model.editing)model.setEditing(false);else returnTo?.onReturn();}}:{})} onClose={()=>{model.setOpen(false);model.setEditing(false);}}>
    <Segmented block className="path-workspace-tabs" aria-label={t('Path workspace view')} value={view} options={[{value:'trails',label:t('Trails')},{value:'approaches',label:t('Approaches')},{value:'osm',label:t('OSM contributions')}]} onChange={value=>onView(value as typeof view)}/>
    <div hidden={view!=='approaches'} style={{marginTop:12}}>{approachSelector}{approaches?<><Typography.Paragraph strong>{sectorName}</Typography.Paragraph>{approaches}</>:<Typography.Paragraph>{t('Select a sector to browse or draw its approach paths.')}</Typography.Paragraph>}</div>
    {/* Stay mounted so unsaved contribution work survives view switches; only the visible view drives the map. */}
    {osmVisited?<div hidden={view!=='osm'}><WorkspaceApproachMapContext.Provider value={view==='osm'&&model.open&&visible?onPathMap:hiddenPathMap}><OsmContributionPanel canEdit={canEdit}/></WorkspaceApproachMapContext.Provider></div>:null}
    {view==='trails'?<>
    <div className="site-detail-stack" style={{display:'flex',flexDirection:'column',gap:12}}>
      {model.loadError?<Alert type="warning" message={tm(model.loadError)} description={t('Your drawing is retained. You can keep editing and retry loading trails.')} action={<Button onClick={model.refresh}>{t('Retry')}</Button>}/>:null}
      {model.error?<Alert type="error" message={tm(model.error)}/>:null}
      {model.notice?<Alert type="info" role="status" message={tm(model.notice)}/>:null}
      {editing&&draft?<>
        <label>{t('Trail name (optional)')}<Input aria-label={t('Trail name (optional)')} placeholder={t('Automatic locality name and number')} maxLength={240} value={draft.name} onChange={event=>model.changeDraft(d=>({...d,name:event.target.value}))}/></label>
        <label>{t('Notes')}<Input.TextArea aria-label={t('Trail notes')} maxLength={10000} rows={3} value={draft.notes} onChange={event=>model.changeDraft(d=>({...d,notes:event.target.value}))}/></label>
        <WorkspaceApproachMapContext.Provider value={onPathMap}>
          <ApproachDrawingEditor key={draft.trailId} purpose="trail" online={model.online} network={authoring.network??null}
            {...(authoring.catalog?{catalog:authoring.catalog}:{})} disabled={!canEdit||!!model.conflict}
            {...(draft.pathHistory?{initialHistory:draft.pathHistory}:draft.history.present.coordinates.length?{
              initialHistory:{past:[],future:[],present:{sections:[],anchors:trailDrawingCoordinates(draft.history.present),mode:'FREE' as const}}}:{})}
            {...(draft.branchFrom?{start:draft.branchFrom}:{})}
            initialSections={draft.branchFrom?[]:draft.base?.sections??[]} onHistory={onHistory} onSave={model.saveSections}/>
        </WorkspaceApproachMapContext.Provider>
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
        <Space wrap>
          <Button onClick={()=>model.setEditing(false)}>{t('Close drawing')}</Button>
          <Button danger onClick={confirmDiscard}>{t('Discard drawing')}</Button></Space>
      </>:<>
        <Space wrap>{canEdit?<Button type="primary" icon={<Pencil size={15}/>} onClick={model.begin}>{t(draft?'Resume drawing':'Draw trail')}</Button>:null}
          <Button onClick={model.refresh}>{t('Refresh')}</Button>
          <Button disabled={!model.online||!model.unlocked||!model.items.length} loading={model.busy} icon={<Download size={14}/>}
            onClick={()=>attempt(()=>model.download(model.items.map(item=>item.record.trailId)))}>{t('Save selection offline')}</Button></Space>
        <Input.Search aria-label={t('Search trails')} placeholder={t(model.online?'Search trails':'Search saved trails')} value={model.search} onChange={event=>model.setSearch(event.target.value)}/>
        {model.limited||model.searchLimited?<Alert type="info" message={t('More trails are available. Zoom in or narrow the search.')}/>:null}
        {model.selected?<Card size="small" title={model.selected.record.name||t('Unnamed trail')}>
          <p>{t('Drawn in Rockdev')} · {model.selected.record.difficulty??t('Difficulty unknown')} · {Math.round(model.selected.record.distanceMetres)} m
            {model.selected.record.geometry.type==='MultiLineString'?<> · {t('{count} branches',{count:model.selected.record.geometry.coordinates.length})}</>:null}</p>
          {branchPicking?<Alert type="info" role="status" message={t('Tap the trail where the new branch starts.')}/>:null}
          {separating?<Alert type="info" role="status" message={t('Tap the branch to separate.')}/>:null}
          {joining?<div className="trail-join-choice" role="group" aria-label={t('Trails to join')}>
            {touching.length?<><Typography.Paragraph>{t('Choose the trails that touch this one. They become branches of «{name}».',{name:model.selected.record.name||t('Unnamed trail')})}</Typography.Paragraph>
              <Checkbox.Group value={joining} onChange={value=>setJoining(value as string[])} options={touching.map(r=>({value:r.trailId,
                label:`${r.name||t('Unnamed trail')} · ${Math.round(r.distanceMetres)} m`}))}/>
              <Space wrap><Button type="primary" disabled={!joining.length} loading={model.busy}
                onClick={()=>{const others=touching.filter(r=>joining.includes(r.trailId));void model.merge(model.selected!.record,others).then(ok=>{if(ok)setJoining(undefined);});}}>
                {t('Join {count} trails',{count:joining.length+1})}</Button><Button onClick={()=>setJoining(undefined)}>{t('Cancel')}</Button></Space></>
              :<Typography.Paragraph>{t('No other trail touches this one here. Trails join where they meet, within 3 m.')}</Typography.Paragraph>}
          </div>:null}
          <Typography.Paragraph>{model.selected.record.notes}</Typography.Paragraph>
          <Tag>{t(model.selected.status==='LOCAL'?'Saved on this device':model.selected.status==='REVIEW'?'Needs review':'Synced')}</Tag>
          {model.selected.record.retiredAt?<Tag>{t('Retired')}</Tag>:null}
          <Space wrap><Button onClick={()=>locate(model.selected!.record)}>{t('Locate trail')}</Button>
            {canEdit&&!model.selected.record.retiredAt?<Button icon={<Pencil size={14}/>} onClick={()=>model.edit(model.selected!)}>{t('Edit trail')}</Button>:null}
            {canEdit&&!model.selected.record.retiredAt&&model.selected.record.sections?<Button icon={<GitBranch size={14}/>} type={branchPicking?'primary':'default'}
              onClick={()=>setBranchPicking(value=>!value)}>{t(branchPicking?'Cancel branch':'Draw branch')}</Button>:null}
            {canEdit&&!model.selected.record.retiredAt&&model.selected.record.sections&&model.online?<Button icon={<GitMerge size={14}/>} type={joining?'primary':'default'}
              onClick={()=>setJoining(value=>value?undefined:[])}>{t('Join with…')}</Button>:null}
            {canEdit&&!model.selected.record.retiredAt&&model.selected.record.geometry.type==='MultiLineString'&&model.online?<Button icon={<Split size={14}/>} type={separating?'primary':'default'}
              onClick={()=>setSeparating(value=>!value)}>{t(separating?'Cancel':'Separate branch')}</Button>:null}
            {model.selected.status==='REVIEW'?<Button onClick={()=>attempt(()=>model.review(model.selected!))}>{t('Review changes')}</Button>:null}
            <Button disabled={!model.online||!model.unlocked} onClick={()=>attempt(()=>model.download([model.selected!.record.trailId]))}>{t('Save trail offline')}</Button>
            {canEdit&&!model.selected.record.retiredAt?<Button danger disabled={model.busy} onClick={()=>Modal.confirm({title:t('Retire this trail?'),
              content:t('Its revisions and sync receipts remain in history.'),okText:t('Retire'),onOk:()=>model.retire(model.selected!)})}>{t('Retire')}</Button>:null}</Space>
        </Card>:null}
        {model.items.map(item=><Button key={item.record.trailId} className="map-hit-choice" onClick={()=>model.inspect(item.record.trailId)} icon={<Route size={16} color={trailColor(item.record.difficulty)}/>}>
          <strong>{item.record.name||t('Unnamed trail')}</strong><span>{item.record.difficulty??t('Difficulty unknown')}{item.record.geometry.type==='MultiLineString'?<> · {t('{count} branches',{count:item.record.geometry.coordinates.length})}</>:null} · {Math.round(item.record.distanceMetres)} m · {t(item.status==='LOCAL'?'Saved on this device':item.status==='REVIEW'?'Needs review':'Synced')}</span></Button>)}
        {!model.items.length?<Typography.Text>{t('No trails in this view. Draw a trail or search by name.')}</Typography.Text>:null}
      </>}
    </div>
    </>:null}
  </WorkspacePanel>;
}

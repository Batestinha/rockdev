import {useRockdevOffline} from './RockdevOfflineContext.js';
import {editSharedPaths} from './path-network-api.js';
import {SharedPathPicker} from './SharedPathPicker.js';
import {PathEvidenceForm} from './PathEvidenceForm.js';
import {PathTrackPanel} from './PathTrackPanel.js';
import {useLanguage} from './language.js';
import {useContext,useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Segmented,Select,Space,Tag,Typography} from 'antd';
import {approachComponentIdentity,canonicalJson,ApproachSnapError,approachLength,approachReachesSector,nearestSectorBorder,type PathSectionMetadata,type ApproachCoordinate,type ApproachNetworkBindingSchema,type ApproachSection,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import {ApproachMap} from './ApproachMap.js';
import {approachPointNumbers} from './approach-point-numbers.js';
import './approach-drawing.css';
import {ApproachNetworkClient,loadCurrentApproachNetwork} from './approach-network-client.js';
import {PathAuthoringContext} from './path-authoring-context.js';
import {addApproachAnchor,approachDrawingHistory,commitApproachSection,completeApproachDrawing,dragFreeApproachVertex,
  redoApproachDrawing,undoApproachDrawing,changeApproachDrawing,setDirectParkingConnection,commitMatchedApproach,type ApproachDrawingHistory} from './approach-drawing.js';
import {drawingSource,drawingSummary,type DrawingSource} from './approach-auto-drawing.js';
import {editSavedApproachPoint,savedPointRemovable,sectionPoints,type SavedPointEdit} from './approach-point-editing.js';
const SOURCE_LABEL:Record<DrawingSource,string>={OSM:'Mapped path · OSM',ROCKDEV:'RockDev trail',NEW:'New · RockDev trail',CONNECTOR:'Connector'};

/** Points are recorded synchronously, in click order. Following paths is an explicit
 * mode with a cancellable preview; a failed match never silently creates a line. */
const metresLabel=(metres:number)=>metres>0&&metres<1?'<1 m':metres>=1000?`${(metres/1000).toFixed(1)} km`:`${Math.round(metres)} m`;
export function ApproachDrawingEditor({catalog,online,network,start,end,sectorBoundary,initialSections=[],initialRadius=10,initialHistory,onHistory,onRadiusSave,onSave,
  purpose='approach',disabled=false}:{
  catalog?:RockdevMapCatalog;online:boolean;network:z.infer<typeof ApproachNetworkBindingSchema>|null;
  start?:ApproachCoordinate;end?:ApproachCoordinate;initialSections?:ApproachSection[];initialRadius?:number;initialHistory?:ApproachDrawingHistory;
  sectorBoundary?:{name:string;footprint:GeoJSON.Polygon|GeoJSON.MultiPolygon};
  purpose?:'trail'|'approach';disabled?:boolean;
  onHistory?:(history:ApproachDrawingHistory)=>void;onSave:(sections:ApproachSection[])=>Promise<void>;
  onRadiusSave?:(radiusMetres:number)=>Promise<void>;
}){
  const offline=useRockdevOffline();
  const savedWorkspace=offline.snapshot?.workspace;
  const retainedPaths=!online&&savedWorkspace&&'pathNetwork' in savedWorkspace?savedWorkspace.pathNetwork??[]:undefined;
  const {t,tm}=useLanguage(),authoring=useContext(PathAuthoringContext);
  const [history,setHistory]=useState<ApproachDrawingHistory>(()=>{const h=initialHistory??approachDrawingHistory(start,initialSections),first=h.present.sections[0];
    if(purpose==='trail'&&h.present.sections.length===1&&first?.mode==='FREE'&&!first.traversal&&h.present.anchors.length<=1)
      return {...h,present:{sections:[],anchors:first.coordinates,mode:'FREE' as const,...(first.path?{activePath:first.path}:{}),...(first.topology?{anchorNodeIds:first.topology.nodeIds,activeOsm:first.topology.osm}:{})}};
    return {...h,present:{...h.present,mode:h.present.mode??(purpose==='approach'&&!initialSections.length?'FOLLOW':'FREE')}};
  });
  // Native map callbacks can arrive before React renders the previous click.
  // Advance the history synchronously so rapid points are never overwritten.
  const currentHistory=useRef(history);
  const [selectedSection,setSelectedSection]=useState(-1);
  const mode=history.present.mode??'FREE';
  const [loadedNetwork,setLoadedNetwork]=useState<z.infer<typeof ApproachNetworkBindingSchema>|null>(null);
  const effectiveNetwork=network??loadedNetwork;
  useEffect(()=>{if(!online||network)return;const abort=new AbortController();void loadCurrentApproachNetwork(abort.signal).then(setLoadedNetwork).catch(()=>undefined);return()=>abort.abort();},[online,network]);
  const [retry,setRetry]=useState(0);
  const [matchFailure,setMatchFailure]=useState<ApproachSnapError>();
  const [localizedError,setLocalizedError]=useState<string>();
  const [radius,setRadius]=useState(initialRadius),[preview,setCandidate]=useState<Awaited<ReturnType<ApproachNetworkClient['snap']>>&{anchors:ApproachCoordinate[];anchorModes:('AUTO'|'SNAP'|'NEW')[];radiusMetres:number;network:z.infer<typeof ApproachNetworkBindingSchema>}>(),[classifying,setClassifying]=useState(false),
    [routing,setRouting]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState<string>(),[selected,setSelected]=useState(0),[insert,setInsert]=useState(false),[review,setReview]=useState(false),[details,setDetails]=useState(false);
  const reviewed=useRef<ApproachDrawingHistory|undefined>(undefined);
  const client=useRef<ApproachNetworkClient|undefined>(undefined),generation=useRef(0),mounted=useRef(true);
  const callbacks=useRef({onHistory});callbacks.current={onHistory};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;client.current?.dispose();};},[]);
  useEffect(()=>{callbacks.current.onHistory?.(history);},[history]);
  const anchorModes=history.present.anchors.map((_,i)=>history.present.anchorOverrides?.[history.present.anchorNodeIds?.[i]??'']??'AUTO');
  const anchorKey=JSON.stringify([history.present.anchors,anchorModes]),networkKey=JSON.stringify(effectiveNetwork);
  const matched=preview&&JSON.stringify([preview.anchors,preview.anchorModes])===anchorKey&&preview.radiusMetres===radius&&preview.network.manifestSha256===effectiveNetwork?.manifestSha256?preview:undefined;
  const candidate=matched?.section;
  useEffect(()=>{
    const current=++generation.current,controller=new AbortController();setCandidate(undefined);setRouting(false);setError(undefined);setMatchFailure(undefined);setLocalizedError(undefined);
    if(mode!=='FOLLOW'||history.present.anchors.length<2)return;
    if(!effectiveNetwork){setError('Mapped paths are unavailable. Your points are kept. Retry when coverage is available or choose Draw points.');return;}
    setRouting(true);setError(undefined);
    const timer=setTimeout(()=>{client.current??=new ApproachNetworkClient(retainedPaths);
      void client.current.snap(effectiveNetwork,history.present.anchors,radius,controller.signal,history.present.pathEdits,anchorModes).then(result=>{
        // New-trail legs come back without path facts; they carry this author's metadata like drawn points.
        const sections=authored(result.sections);
        if(mounted.current&&generation.current===current)setCandidate({...result,sections,anchors:history.present.anchors,anchorModes,radiusMetres:radius,network:effectiveNetwork});
      }).catch(cause=>{if(mounted.current&&generation.current===current&&!controller.signal.aborted){
        const failure=cause instanceof ApproachSnapError?cause:undefined,index=failure?.anchorIndex;
        setMatchFailure(failure);if(index!==undefined)setSelected(index);
        const number=index===undefined?undefined:approachPointNumbers(history.present).active[index];
        setLocalizedError(failure?.code==='NO_EDGE_WITHIN_RADIUS'&&number!==undefined?
          failure.distanceMetres!==undefined?t('Point {number}: no routable path within {radius} m. The nearest is {distance} m away.',{number,radius,distance:Math.ceil(failure.distanceMetres)}):t('Point {number}: no routable path within {radius} m.',{number,radius}):
          failure?.code==='DISCONNECTED'&&number!==undefined?t('No mapped connection to point {number}. Draw the missing section or move this point.',{number}):
          failure?.code==='MISSING_COVERAGE'&&number!==undefined?t('Routing coverage is missing at point {number}. Your points are kept.',{number}):
          t('Could not match paths. Your points are kept. Retry or choose Draw points.'));
      }
      }).finally(()=>{if(mounted.current&&generation.current===current)setRouting(false);});},180);
    return()=>{clearTimeout(timer);controller.abort();};
  },[anchorKey,networkKey,radius,mode,retry]);
  const revisedPath=(path:PathSectionMetadata)=>{const initial=initialSections.find(v=>v.mode==='FREE'&&v.path?.segmentId===path.segmentId);
    return {...path,revision:initial?.mode==='FREE'&&initial.path?initial.path.revision+1:path.revision};};
  const change=(action:(h:ApproachDrawingHistory)=>ApproachDrawingHistory)=>{
    setLocalizedError(undefined);setMatchFailure(undefined);
    try{const next=action(currentHistory.current);currentHistory.current=next;setHistory(next);setError(undefined);}catch(e){setError(e instanceof Error?e.message:String(e));}
  };
  const metadata=():PathSectionMetadata=>({schemaVersion:1,segmentId:crypto.randomUUID(),revision:1,classification:'UNVERIFIED',
    sources:(authoring.sources??[authoring.source]).map(s=>({...s,recordedAt:new Date().toISOString()})),evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:{},derivedFrom:[]});
  /** New-trail legs come back from routing without path facts; give them this author's metadata. */
  const authored=(sections:ApproachSection[])=>sections.map(s=>s.mode==='FREE'&&!s.path?{...s,path:metadata()}:s);
  const freePath=(d:import('./approach-drawing.js').ApproachDrawing)=>{d.activePath=revisedPath(d.activePath??metadata());
    for(const source of authoring.sources??[authoring.source])if(!d.activePath.sources.some(s=>s.sourceId===source.sourceId&&s.edition===source.edition))d.activePath.sources.push({...source,recordedAt:new Date().toISOString()});};
  const insertPoint=(coordinate:ApproachCoordinate)=>change(h=>{const next=changeApproachDrawing(h,d=>{const index=Math.min(selected+1,d.anchors.length);d.anchors.splice(index,0,coordinate);d.anchorNodeIds!.splice(index,0,crypto.randomUUID());d.activeOsm?.nodeIds.splice(index,0,null);if(mode==='FREE')freePath(d);});
    setSelected(selected+1);setInsert(false);return next;});
  const editSaved=async(edit:SavedPointEdit)=>{
    const expected=currentHistory.current;if(saving||review||classifying)return;
    setClassifying(true);setInsert(false);setError(undefined);
    try{
      const next=await editSavedApproachPoint(expected,edit,{allowStart:!start,allowEnd:!end,
        match:async(anchors,pathEdits)=>{if(!effectiveNetwork)throw Error('Mapped paths are unavailable. Your points are kept. Retry when coverage is available or choose Draw points.');
          client.current??=new ApproachNetworkClient(retainedPaths);const result=await client.current.snap(effectiveNetwork,anchors,radius,undefined,pathEdits);return {...result,sections:authored(result.sections)};},
        revise:section=>{section.path=revisedPath(section.path??metadata());
          for(const source of authoring.sources??[authoring.source])if(!section.path.sources.some(s=>s.sourceId===source.sourceId&&s.edition===source.edition))section.path.sources.push({...source,recordedAt:new Date().toISOString()});},
      });
      if(mounted.current&&currentHistory.current===expected){
        change(()=>next);
        const before=approachPointNumbers(expected.present),after=approachPointNumbers(next.present);
        const wanted=Math.min(after.count,(before.sections[edit.section]?.[edit.vertex]??1)+(edit.kind==='insert'?1:0));
        after.sections.forEach((points,section)=>points.forEach((number,vertex)=>{if(number===wanted){setSelectedSection(section);setSelected(vertex);}}));
      }
    }catch(cause){if(mounted.current)setError(cause instanceof Error?cause.message:String(cause));}
    finally{if(mounted.current)setClassifying(false);}
  };
  const existing=new Set(initialSections.flatMap(s=>s.mode==='FREE'&&s.path?[s.path.segmentId]:[]));
  const pick=(coordinate:ApproachCoordinate)=>{
    if(saving||review||classifying)return;
    if(insert){if(selectedChoice&&selectedChoice.section>=0)void editSaved({...selectedChoice,kind:'insert',coordinate});else insertPoint(coordinate);return;}
    setSelectedSection(-1);
    change(h=>{const next=addApproachAnchor(h,coordinate);if(next===h)return h;
      if(next.present.mode!=='FOLLOW'&&next.present.anchors.length>=2)freePath(next.present);
      setSelected(next.present.anchors.length-1);return next;});
  };
  /** Replace a followed section with the user's own straight line, or try to follow a mapped path along a drawn one. */
  const ownLine=(index:number)=>change(h=>changeApproachDrawing(h,d=>{const s=d.sections[index]!,a=s.coordinates[0]!,b=s.coordinates.at(-1)!;
    d.sections.splice(index,1,{mode:'FREE',coordinates:[a,b],path:{...metadata(),sources:(authoring.sources??[authoring.source]).map(v=>({...v,recordedAt:new Date().toISOString()}))}});}));
  const followMapped=async(index:number)=>{const expected=currentHistory.current,s=expected.present.sections[index];if(!s||s.mode!=='FREE'||!effectiveNetwork)return;setClassifying(true);
    try{client.current??=new ApproachNetworkClient(retainedPaths);const anchors=s.coordinates.length<=128?s.coordinates:[s.coordinates[0]!,s.coordinates.at(-1)!];
      const result=await client.current.snap(effectiveNetwork,anchors,radius,undefined,expected.present.pathEdits);
      if(!mounted.current||currentHistory.current!==expected)return;
      change(h=>changeApproachDrawing(h,d=>{d.sections.splice(index,1,...authored(result.sections));if(JSON.stringify(d.pathEdits)!==JSON.stringify(result.pathEdits))d.pathEditsObservedAt=new Date().toISOString();d.pathEdits=result.pathEdits;}));}
    catch(e){setError(e instanceof Error?e.message:'No mapped path follows this section.');}finally{if(mounted.current)setClassifying(false);}};
  const finishActive=(h=currentHistory.current)=>{if(h.present.anchors.length<2)return h;
    const currentMode=h.present.mode??'FREE';
    if(currentMode==='FREE'&&!h.present.activePath)h={...h,present:{...h.present,activePath:metadata()}};
    if(currentMode==='FOLLOW'){if(!matched)throw Error('Preview the current path points before committing.');return commitMatchedApproach(h,matched);}
    return commitApproachSection(h,'FREE');};
  const switchMode=async(nextMode:'FREE'|'FOLLOW')=>{
    if(nextMode===mode)return;
    const expected=currentHistory.current;setInsert(false);setClassifying(true);
    try{
      let next=expected;
      if(expected.present.anchors.length>1){
        if(mode==='FREE'||candidate)next=finishActive(expected);
        else if(nextMode==='FREE'&&effectiveNetwork&&matchFailure?.anchorIndex!==undefined&&matchFailure.anchorIndex>=2){
          // Preserve the already routable prefix when just the last part is missing.
          client.current??=new ApproachNetworkClient(retainedPaths);
          const prefix=await client.current.snap(effectiveNetwork,expected.present.anchors.slice(0,matchFailure.anchorIndex),radius,undefined,expected.present.pathEdits);
          if(!mounted.current||currentHistory.current!==expected)return;
          next=commitMatchedApproach(expected,{...prefix,sections:authored(prefix.sections)},matchFailure.anchorIndex);
        }
      }
      const changed=changeApproachDrawing(next,d=>{d.mode=nextMode;if(nextMode==='FREE'&&d.anchors.length>1)freePath(d);});
      change(()=>({...changed,past:[...expected.past.slice(-49),expected.present]}));
    }catch(cause){if(mounted.current){setLocalizedError(undefined);setError(cause instanceof Error?cause.message:String(cause));}}
    finally{if(mounted.current)setClassifying(false);}
  };
  const reviewPath=()=>{try{
    const completed=finishActive();completeApproachDrawing(completed.present,start,end);
    const last=completed.present.sections.at(-1)!.coordinates.at(-1)!;
    if(sectorBoundary&&!approachReachesSector(sectorBoundary.footprint,last))
      throw Error('Finish inside the sector or on its boundary before reviewing.');
    change(()=>completed);reviewed.current=completed;setError(undefined);setInsert(false);setReview(true);
  }catch(e){setError(e instanceof Error?e.message:String(e));}};
  const connectEnd=(point:ApproachCoordinate)=>change(h=>{
    const finished=h.present.anchors.length>1?finishActive(h):h;
    const next=addApproachAnchor({...finished,present:{...finished.present,mode:'FREE'}},point);
    if(next.present.anchors.length>1)freePath(next.present);
    setSelected(next.present.anchors.length-1);
    return {...next,past:[...h.past.slice(-49),h.present]};
  });
  const save=async()=>{setSaving(true);setError(undefined);
    try{const completed=reviewed.current??finishActive(),sections=completeApproachDrawing(completed.present,start,end),last=sections.at(-1)!.coordinates.at(-1)!;
      if(sectorBoundary&&!approachReachesSector(sectorBoundary.footprint,last))throw Error('Finish inside the sector or on its boundary before reviewing.');
      if(completed.present.pathEdits?.length){const upserts=completed.present.pathEdits;await editSharedPaths({mutationId:approachComponentIdentity(upserts[0]!.metadata.segmentId,'approach-junctions:'+canonicalJson(upserts)),observedAt:completed.present.pathEditsObservedAt??(completed.present.pathEditsObservedAt=new Date().toISOString()),replacements:[],upserts});}
      await onSave(sections);}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:String(e));}
    finally{if(mounted.current)setSaving(false);}
  };
  const coordinates=[...history.present.sections.flatMap(s=>s.coordinates),...history.present.anchors];
  const active=history.present.anchors,summary=drawingSummary([...history.present.sections,...(mode==='FOLLOW'&&matched?matched.sections:[])],mode==='FOLLOW'?[]:active,existing);
  const numbering=approachPointNumbers(history.present),busy=saving||classifying;
  const pointChoices:{value:string;label:string;section:number;vertex:number;last:number}[]=[];
  history.present.sections.forEach((section,index)=>sectionPoints(section).forEach((_coordinate,vertex)=>{
    const number=numbering.sections[index]![vertex]!,value={value:`${index}:${vertex}`,label:t('Point {number}',{number}),section:index,vertex,last:sectionPoints(section).length-1};
    if(pointChoices.at(-1)?.label===value.label)pointChoices[pointChoices.length-1]=value;else pointChoices.push(value);
  }));
  active.forEach((_p,vertex)=>{if(vertex===0&&history.present.sections.length)return;pointChoices.push({value:`-1:${vertex}`,label:t('Point {number}',{number:numbering.active[vertex]!}),section:-1,vertex,last:active.length-1});});
  const selectedChoice=pointChoices.find(p=>p.value===`${selectedSection}:${selected}`)??pointChoices.at(-1);
  const selectPoint=(index:number,section=-1)=>{setSelected(index);setSelectedSection(section);setInsert(false);};
  const canReview=coordinates.length>=2&&!busy&&!routing&&(mode!=='FOLLOW'||active.length<2||Boolean(candidate));
  const sectorJoin=sectorBoundary&&coordinates.length?nearestSectorBorder(sectorBoundary.footprint,coordinates.at(-1)!):undefined;
  const reachedSector=sectorBoundary&&coordinates.length>0&&approachReachesSector(sectorBoundary.footprint,coordinates.at(-1)!);
  const parkingEditable=history.present.sections.length===0||history.present.sections.length===1&&history.present.directParking;
  return <Space direction="vertical" className="approach-drawing-editor" style={{width:'100%'}}>
    {error||localizedError?<Alert className="approach-drawing-error" type="warning" showIcon message={localizedError??tm(error!)} action={mode==='FOLLOW'&&!review?<Space wrap>
      <Button size="small" disabled={routing||busy} onClick={()=>setRetry(value=>value+1)}>{t('Retry path matching')}</Button>
      {matchFailure?<Button size="small" disabled={routing||busy} onClick={()=>void switchMode('FREE')}>{t('Draw missing section')}</Button>:null}
    </Space>:undefined}/>:null}
    <div className="approach-drawing-status" aria-live="polite">
      <strong>{t(review?'3. Review and save':coordinates.length?'2. Draw the walking path':'1. Choose the starting point')}</strong>
      <span>{t(review?'Check the orange path on the map. Nothing is saved until you confirm.':insert?'Click the map to insert a point after the selected number.':initialSections.length?'Drag a numbered point to adjust the route. Existing paths are matched again. Parking stays fixed.':mode==='FOLLOW'?'Click along the paths you want to use. Points on a path follow it; points away from paths start new trail.':'Each click adds the next numbered point. Drag a point to adjust it.')}</span>
    </div>
    {!review?<>
      {start&&purpose==='approach'?<div className="approach-parking-connection"><Checkbox checked={history.present.directParking===true} disabled={busy||!parkingEditable}
        onChange={event=>change(h=>setDirectParkingConnection(h,event.target.checked))}>{t('Straight connection from parking')}</Checkbox>
        <span>{t('Dashed: parking to your first point. Path matching starts there; the internal route is not mapped.')}</span></div>:null}
      <Segmented block aria-label={t('Drawing mode')} value={mode} disabled={busy}
        options={[{value:'FOLLOW',label:t('Follow paths')},{value:'FREE',label:t('Draw points')}]}
        onChange={value=>void switchMode(value as 'FREE'|'FOLLOW')}/>
      <span className="approach-drawing-legend"><i aria-hidden="true"/>{t('Orange: approach · dotted: parking connection')}</span>
      {mode==='FOLLOW'?<label className="approach-snap-distance">{t('Match paths within')}
        <Select aria-label={t('Path matching distance')} value={radius} disabled={busy} options={[...new Set([10,25,50,100,radius])].sort((a,b)=>a-b).map(value=>({value,label:`${value} m`}))}
          onChange={value=>{setRadius(value);void onRadiusSave?.(value).catch(cause=>setError(cause instanceof Error?cause.message:String(cause)));}}/>
      </label>:null}
      <Space wrap><Button disabled={!history.past.length||busy} onClick={()=>{setInsert(false);change(undoApproachDrawing);}}>{t('Undo')}</Button>
        <Button disabled={!history.future.length||busy} onClick={()=>{setInsert(false);change(redoApproachDrawing);}}>{t('Redo')}</Button></Space>
    </>:null}
    <ApproachMap editing {...(catalog?{catalog}:{})} online={online} center={start??coordinates[0]??[-9,38.5]} drawing={review?reviewed.current!.present:history.present} readOnly={busy||review} selectedPoint={selectedChoice?.vertex??selected} selectedSection={selectedChoice?.section??selectedSection} onSelectPoint={selectPoint}
      {...(!review&&candidate?{candidate}:{})} {...(!review&&matched?.snapLinks?.length?{snapLinks:matched.snapLinks}:{})} {...(review?{reviewLabels:{start:t('Start'),end:t('Destination')}}:{})} {...(sectorBoundary?{footprint:sectorBoundary.footprint}:{})} free={mode==='FREE'} freeFinalEndpoint={!end} freeStart={!start} existing={[...existing]}
      endpoints={[...(start?[{id:'start',name:'Parking start',coordinate:start}]:[]),...(end?[{id:'end',name:'Shared join',coordinate:end}]:[])]}
      onPick={pick} onDrag={(section,vertex,coordinate)=>{if(section>=0){void editSaved({section,vertex,coordinate,kind:'move'});return;}change(h=>{
        const next=dragFreeApproachVertex(h,section,vertex,coordinate,!end,!start);
        if(section===-1&&next.present.activePath){next.present.activePath=revisedPath(next.present.activePath);for(const source of authoring.sources??[authoring.source])if(!next.present.activePath.sources.some(s=>s.sourceId===source.sourceId&&s.edition===source.edition))next.present.activePath.sources.push(source);}
        if(section>=0){const s=next.present.sections[section];if(s?.mode==='FREE'){
          const previous=initialSections.find(v=>v.mode==='FREE'&&v.path?.segmentId===s.path?.segmentId);
          s.path??=metadata();if(previous?.mode==='FREE'&&previous.path)s.path.revision=previous.path.revision+1;
          for(const source of authoring.sources??[authoring.source])if(!s.path.sources.some(v=>v.sourceId===source.sourceId&&v.edition===source.edition))s.path.sources.push(source);
        }}return next;
      });}}/>
    {!review&&selectedChoice?<details className="approach-point-tools"><summary>{t('Edit numbered points')}</summary><Space wrap>
      <Select aria-label={t('Selected path point')} disabled={busy} value={selectedChoice.value} onChange={value=>{const p=pointChoices.find(p=>p.value===value)!;selectPoint(p.vertex,p.section);}}
        options={pointChoices}/>
      <Button disabled={busy||selectedChoice.section>=0&&selectedChoice.vertex===selectedChoice.last} type={insert?'primary':'default'} onClick={()=>setInsert(!insert)}>{t(insert?'Cancel insert':'Insert after point')}</Button>
      <Button disabled={busy||(selectedChoice.section>=0?!savedPointRemovable(history.present,selectedChoice.section,selectedChoice.vertex,!start,!end):numbering.count<=2||(!!start||!!history.present.sections.length)&&selectedChoice.vertex===0)} onClick={()=>{
        if(selectedChoice.section>=0){void editSaved({...selectedChoice,kind:'remove'});return;}
        change(h=>changeApproachDrawing(h,d=>{const index=selectedChoice.vertex;d.anchors.splice(index,1);d.anchorNodeIds!.splice(index,1);d.activeOsm?.nodeIds.splice(index,1);if(d.activePath)d.activePath=revisedPath(d.activePath);}));
      }}>{t('Remove point')}</Button>
      {mode==='FOLLOW'&&selectedChoice.section<0?<Select aria-label={t('Point behaviour')} disabled={busy} style={{minWidth:200}}
        value={history.present.anchorOverrides?.[history.present.anchorNodeIds?.[selectedChoice.vertex]??'']??'AUTO'}
        onChange={(value:'AUTO'|'SNAP'|'NEW')=>change(h=>changeApproachDrawing(h,d=>{const id=d.anchorNodeIds?.[selectedChoice.vertex];if(!id)return;
          const overrides={...d.anchorOverrides};if(value==='AUTO')delete overrides[id];else overrides[id]=value;
          if(Object.keys(overrides).length)d.anchorOverrides=overrides;else delete d.anchorOverrides;}))}
        options={[{value:'AUTO',label:t(matched?.anchorKinds?.[selectedChoice.vertex]==='NEW'?'Automatic (new trail)':matched?.anchorKinds?.[selectedChoice.vertex]==='SNAP'?'Automatic (snaps to path)':'Automatic')},
          {value:'SNAP',label:t('Snap to path')},{value:'NEW',label:t('New trail')}]}/>:null}
      {purpose==='trail'?<Button disabled={active.length<3} onClick={()=>{if(active.at(-1)?.[0]===coordinates[0]?.[0]&&active.at(-1)?.[1]===coordinates[0]?.[1])change(h=>changeApproachDrawing(h,d=>{d.anchors.pop();d.anchorNodeIds!.pop();d.activeOsm?.nodeIds.pop();if(d.activePath)d.activePath=revisedPath(d.activePath);}));else pick(coordinates[0]!);}}>{t(active.at(-1)?.[0]===coordinates[0]?.[0]&&active.at(-1)?.[1]===coordinates[0]?.[1]?'Open loop':'Close loop')}</Button>:null}
    </Space></details>:null}
    {insert?<Typography.Text role="status">{t('Click the map to insert the next point.')}</Typography.Text>:null}
    {routing||classifying?<Typography.Text role="status">{t('Finding the mapped path…')}</Typography.Text>:null}
    <Typography.Text role="status" className="drawing-summary">{t('{followed} on existing paths · {fresh} new',{followed:metresLabel(summary.followed),fresh:metresLabel(summary.fresh)})}</Typography.Text>
    {summary.connectors>0?<Typography.Text type="secondary">{t('{distance} of diagrammatic connections · internal route not mapped',{distance:metresLabel(summary.connectors)})}</Typography.Text>:null}
    {!review?<details className="approach-extra-details" open={details} onToggle={event=>setDetails(event.currentTarget.open)}><summary>{t('Path sections and details')}</summary>{details?<>
    <Button disabled={!canReview||active.length<2} onClick={()=>change(h=>finishActive(h))}>{t('Start another section')}</Button>
    {history.present.sections.length?<ol className="drawing-sections" aria-label={t('Drawn sections')}>{history.present.sections.map((section,index)=>{const source=drawingSource(section,existing);
      return <li key={index} data-source={source}><Space wrap><Tag color={source==='OSM'?'blue':source==='ROCKDEV'?'green':source==='NEW'?'orange':'default'}>{t(SOURCE_LABEL[source])}</Tag>
        {section.mode==='FREE'&&section.path?.attributes.realName?<span>{section.path.attributes.realName}</span>:null}<span>{metresLabel(approachLength(section.coordinates))}</span>
        {source==='OSM'||source==='ROCKDEV'?<Button size="small" disabled={saving||classifying} onClick={()=>ownLine(index)}>{t('Draw my own line here')}</Button>:null}
        {source==='NEW'&&effectiveNetwork?<Button size="small" disabled={saving||classifying} onClick={()=>void followMapped(index)}>{t('Follow the mapped path')}</Button>:null}</Space></li>;})}</ol>:null}
    {history.present.activePath?<PathEvidenceForm label={t('Current section · grade and facts')} value={history.present.activePath} onChange={activePath=>change(h=>changeApproachDrawing(h,d=>{d.activePath=revisedPath(activePath);}))}/>:null}
    {history.present.sections.map((section,index)=>section.mode==='FREE'&&section.path&&!section.traversal?<PathEvidenceForm key={index} label={t('Section {number} · grade and facts',{number:index+1})} value={section.path} onChange={path=>change(h=>changeApproachDrawing(h,d=>{
      const s=d.sections[index];if(s?.mode==='FREE'){const initial=initialSections.find(v=>v.mode==='FREE'&&v.path?.segmentId===path.segmentId);s.path={...path,revision:initial?.mode==='FREE'&&initial.path?initial.path.revision+1:path.revision};}
    }))}/>:null)}
    <SharedPathPicker online={online} {...(coordinates.length?{near:coordinates.at(-1)!}:{})} onConnect={(coordinate,nodeId)=>change(h=>{
      if(mode!=='FREE')throw Error('Choose Draw new section before attaching its endpoint to a junction.');
      return changeApproachDrawing(h,d=>{const index=d.anchors.length>1?d.anchors.length-1:d.anchors.length;
        if(index===d.anchors.length){d.anchors.push(coordinate);d.anchorNodeIds!.push(nodeId);d.activeOsm?.nodeIds.push(null);}else{d.anchors[index]=coordinate;d.anchorNodeIds![index]=nodeId;if(d.activeOsm)d.activeOsm.nodeIds[index]=null;}
        d.activePath=revisedPath(d.activePath??metadata());});
    })} onUse={(section,connect)=>change(h=>{
      const completed=finishActive(h),last=completed.present.anchors.at(-1),first=section.coordinates[0]!;
      const gap=last&&(last[0]!==first[0]||last[1]!==first[1]);
      if(gap&&!connect)throw Error('The shared section starts elsewhere. Draw a connection or explicitly add an off-path connector.');
      return changeApproachDrawing(completed,d=>{if(gap)d.sections.push({mode:'FREE',coordinates:[last,first],path:{...metadata(),classification:'OFF_PATH'}});
        d.sections.push(section);d.anchors=[section.coordinates.at(-1)!];d.anchorNodeIds=[section.mode==='FREE'?section.topology!.nodeIds.at(-1)!:crypto.randomUUID()];d.mode='FREE';delete d.activeOsm;delete d.activePath;});
    })}/>
    <PathTrackPanel onUse={section=>change(h=>{
      const completed=finishActive(h),last=completed.present.anchors.at(-1);
      if(last&&(last[0]!==section.coordinates[0]![0]||last[1]!==section.coordinates[0]![1]))throw Error('Draw an explicit connecting section to the recorded segment start before adding it.');
      return changeApproachDrawing(completed,d=>{d.sections.push(section);d.anchors=[section.coordinates.at(-1)!];d.anchorNodeIds=[section.mode==='FREE'?section.topology?.nodeIds.at(-1)??crypto.randomUUID():crypto.randomUUID()];d.mode='FREE';delete d.activePath;delete d.activeOsm;});
    })}/>
    </>:null}</details>:null}
    {sectorBoundary?<div className="approach-destination"><strong>{t('Destination')}: {sectorBoundary.name}</strong>
      <span>{t(reachedSector?'Destination reached':'Finish inside the sector or on its boundary.')}</span></div>:null}
    <div className="approach-drawing-actions">
      {review?<><Button disabled={busy} onClick={()=>setReview(false)}>{t('Continue drawing')}</Button>
        <Button type="primary" loading={saving} disabled={disabled||busy||routing} onClick={()=>void save()}>{t(purpose==='trail'?(online?'Save trail':'Save on this device'):'Save approach')}</Button></>:<>
        {end?<Button disabled={!canReview} onClick={()=>connectEnd(end)}>{t('Connect to shared endpoint')}</Button>:null}
        {sectorJoin&&!reachedSector?<Button disabled={!canReview} onClick={()=>connectEnd(sectorJoin.coordinate)}>{t('Connect to sector boundary')} · {metresLabel(sectorJoin.distanceMetres)}</Button>:null}
        <Button type="primary" disabled={!canReview||disabled} onClick={reviewPath}>{t('Review path')}</Button>
      </>}
    </div>
    {summary.fresh>0?<Typography.Text type="secondary">{t('Saving creates {metres} of new RockDev trail. You can add its OpenStreetMap details and contribute it later.',{metres:metresLabel(summary.fresh)})}</Typography.Text>:null}
  </Space>;
}

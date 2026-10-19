import {SharedPathPicker} from './SharedPathPicker.js';
import {PathEvidenceForm} from './PathEvidenceForm.js';
import {PathTrackPanel} from './PathTrackPanel.js';
import {useLanguage} from './language.js';
import {useContext,useEffect,useRef,useState} from 'react';
import {Alert,Button,Select,Space,Tag,Typography} from 'antd';
import {approachLength,approachMetres,nearestSectorBorder,type PathNetworkSection,type PathSectionMetadata,type ApproachCoordinate,type ApproachNetworkBindingSchema,type ApproachSection,type ApproachFollowSectionSchema,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import {ApproachMap} from './ApproachMap.js';
import {ApproachNetworkClient,loadCurrentApproachNetwork} from './approach-network-client.js';
import {PathAuthoringContext} from './path-authoring-context.js';
import {addApproachAnchor,approachDrawingHistory,commitApproachSection,completeApproachDrawing,dragFreeApproachVertex,
  redoApproachDrawing,undoApproachDrawing,changeApproachDrawing,type ApproachDrawingHistory} from './approach-drawing.js';
import {listSharedPaths} from './path-network-api.js';
import {FOLLOW_TOLERANCE_METRES,acceptFollowedLeg,drawingSource,drawingSummary,rockdevRoute,rockdevVertex,type DrawingSource} from './approach-auto-drawing.js';
const SOURCE_LABEL:Record<DrawingSource,string>={OSM:'Mapped path · OSM',ROCKDEV:'RockDev trail',NEW:'New · RockDev trail',CONNECTOR:'Connector'};

/** The same ordered-section editor is used by stand-alone trails and approaches. Each new point is classified:
 * a leg along an existing RockDev trail or a mapped OSM path follows it; anything else becomes new RockDev drawing. */
const metresLabel=(metres:number)=>metres>=1000?`${(metres/1000).toFixed(1)} km`:`${Math.round(metres)} m`;
export function ApproachDrawingEditor({catalog,online,network,start,end,sectorBoundary,initialSections=[],initialRadius=25,initialHistory,onHistory,onRadiusSave,onSave,
  purpose='approach',disabled=false}:{
  catalog?:RockdevMapCatalog;online:boolean;network:z.infer<typeof ApproachNetworkBindingSchema>|null;
  start?:ApproachCoordinate;end?:ApproachCoordinate;initialSections?:ApproachSection[];initialRadius?:number;initialHistory?:ApproachDrawingHistory;
  sectorBoundary?:{name:string;footprint:GeoJSON.Polygon};
  purpose?:'trail'|'approach';disabled?:boolean;
  onHistory?:(history:ApproachDrawingHistory)=>void;onSave:(sections:ApproachSection[])=>Promise<void>;
  onRadiusSave?:(radiusMetres:number)=>Promise<void>;
}){
  const {t,tm}=useLanguage(),authoring=useContext(PathAuthoringContext);
  const [history,setHistory]=useState(()=>{const h=initialHistory??approachDrawingHistory(start,initialSections),first=h.present.sections[0];
    if(purpose==='trail'&&h.present.sections.length===1&&first?.mode==='FREE'&&!first.traversal&&h.present.anchors.length<=1)
      return {...h,present:{sections:[],anchors:first.coordinates,mode:'FREE' as const,...(first.path?{activePath:first.path}:{}),...(first.topology?{anchorNodeIds:first.topology.nodeIds,activeOsm:first.topology.osm}:{})}};
    return h;
  });
  // Native map callbacks can arrive before React renders the previous click.
  // Advance the history synchronously so rapid points are never overwritten.
  const currentHistory=useRef(history);
  // The unfinished run is always new drawing; only a draft retained from the former Follow tool can still be in Follow mode.
  const mode=history.present.mode??'FREE';
  const [loadedNetwork,setLoadedNetwork]=useState<z.infer<typeof ApproachNetworkBindingSchema>|null>(null);
  const effectiveNetwork=network??loadedNetwork;
  useEffect(()=>{if(!online||network)return;const abort=new AbortController();void loadCurrentApproachNetwork(abort.signal).then(setLoadedNetwork).catch(()=>undefined);return()=>abort.abort();},[online,network]);
  const radius=initialRadius,[candidate,setCandidate]=useState<z.infer<typeof ApproachFollowSectionSchema>>(),[classifying,setClassifying]=useState(false),
    [routing,setRouting]=useState(false),[saving,setSaving]=useState(false),[error,setError]=useState<string>(),[selected,setSelected]=useState(0),[insert,setInsert]=useState(false);
  const client=useRef<ApproachNetworkClient|undefined>(undefined),generation=useRef(0),mounted=useRef(true);
  const callbacks=useRef({onHistory});callbacks.current={onHistory};
  useEffect(()=>{mounted.current=true;return()=>{mounted.current=false;client.current?.dispose();};},[]);
  useEffect(()=>{callbacks.current.onHistory?.(history);},[history]);
  const anchorKey=JSON.stringify(history.present.anchors),networkKey=JSON.stringify(effectiveNetwork);
  useEffect(()=>{
    const current=++generation.current,controller=new AbortController();setCandidate(undefined);setRouting(false);
    if(mode!=='FOLLOW'||history.present.anchors.length<2)return;
    if(!effectiveNetwork){setError('Mapped paths are unavailable here. Choose Draw new section to add points yourself.');return;}
    setRouting(true);setError(undefined);
    const timer=setTimeout(()=>{client.current??=new ApproachNetworkClient();
      void client.current.snap(effectiveNetwork,history.present.anchors,radius,controller.signal).then(result=>{
        if(mounted.current&&generation.current===current)setCandidate(result.section);
      }).catch(cause=>{if(mounted.current&&generation.current===current&&!controller.signal.aborted)
        setError(cause instanceof Error?cause.message:'No mapped route was found. Choose Draw new section explicitly.');
      }).finally(()=>{if(mounted.current&&generation.current===current)setRouting(false);});},180);
    return()=>{clearTimeout(timer);controller.abort();};
  },[anchorKey,networkKey,radius,mode]);
  const revisedPath=(path:PathSectionMetadata)=>{const initial=initialSections.find(v=>v.mode==='FREE'&&v.path?.segmentId===path.segmentId);
    return {...path,revision:initial?.mode==='FREE'&&initial.path?initial.path.revision+1:path.revision};};
  const change=(action:(h:ApproachDrawingHistory)=>ApproachDrawingHistory)=>{
    try{const next=action(currentHistory.current);currentHistory.current=next;setHistory(next);setError(undefined);}catch(e){setError(e instanceof Error?e.message:String(e));}
  };
  const metadata=():PathSectionMetadata=>({schemaVersion:1,segmentId:crypto.randomUUID(),revision:1,classification:'UNVERIFIED',
    sources:(authoring.sources??[authoring.source]).map(s=>({...s,recordedAt:new Date().toISOString()})),evidence:{method:'UNKNOWN',notes:'',photoIds:[]},attributes:{},derivedFrom:[]});
  const freePath=(d:import('./approach-drawing.js').ApproachDrawing)=>{d.activePath=revisedPath(d.activePath??metadata());
    for(const source of authoring.sources??[authoring.source])if(!d.activePath.sources.some(s=>s.sourceId===source.sourceId&&s.edition===source.edition))d.activePath.sources.push({...source,recordedAt:new Date().toISOString()});};
  const insertPoint=(coordinate:ApproachCoordinate)=>change(h=>{const next=changeApproachDrawing(h,d=>{const index=Math.min(selected+1,d.anchors.length);d.anchors.splice(index,0,coordinate);d.anchorNodeIds!.splice(index,0,crypto.randomUUID());d.activeOsm?.nodeIds.splice(index,0,null);freePath(d);});
    setSelected(selected+1);setInsert(false);return next;});
  // RockDev sections near a point, cached per ~1 km cell; offline drawing simply does not follow them.
  const rockdevCache=useRef(new Map<string,Promise<PathNetworkSection[]>>());
  const rockdevNear=(point:ApproachCoordinate)=>{if(!online)return Promise.resolve([]);const key=`${point[0].toFixed(2)},${point[1].toFixed(2)}`;
    let value=rockdevCache.current.get(key);if(!value){value=listSharedPaths(point).then(page=>page.sections.filter(s=>!s.promotion||s.promotion!=='OSM')).catch(()=>[]);rockdevCache.current.set(key,value);}return value;};
  const existing=new Set(initialSections.flatMap(s=>s.mode==='FREE'&&s.path?[s.path.segmentId]:[]));
  /** Close the unfinished new drawing (if any) so a followed section can start where it ends. */
  const closeRun=(h:ApproachDrawingHistory)=>h.present.anchors.length>=2?finishActive(h):h;
  const appendFollowed=(sections:ApproachSection[])=>change(h=>{const start=closeRun(h),last=sections.at(-1)!;
    return changeApproachDrawing(start,d=>{d.sections.push(...sections);d.anchors=[last.coordinates.at(-1)!];
      d.anchorNodeIds=[last.mode==='FREE'&&last.topology?last.topology.nodeIds.at(-1)!:crypto.randomUUID()];d.mode='FREE';delete d.activePath;delete d.activeOsm;});});
  const classify=async(raw:ApproachCoordinate)=>{
    const h=currentHistory.current,last=h.present.anchors.at(-1),near=await rockdevNear(raw),snapped=rockdevVertex(near,raw),point=snapped?.coordinate??raw;
    const addFree=()=>change(current=>{const next=current.present.mode==='FOLLOW'?changeApproachDrawing(closeRun(current),d=>{d.mode='FREE';}):current,added=addApproachAnchor(next,point);
      if(added===next)return next;const d=added.present;if(snapped)d.anchorNodeIds![d.anchorNodeIds!.length-1]=snapped.nodeId;if(d.anchors.length>=2)freePath(d);
      setSelected(d.anchors.length-1);return added;});
    if(!last||last[0]===point[0]&&last[1]===point[1]){addFree();return;}
    const straight=approachMetres(last,point),from=rockdevVertex(await rockdevNear(last),last,0.01);
    // A stand-alone trail never re-draws another RockDev trail: it may only start or end on one (as a branch).
    if(purpose==='approach'&&snapped&&from){const route=rockdevRoute([...new Map([...near,...await rockdevNear(last)].map(s=>[s.metadata.segmentId,s])).values()],from.nodeId,snapped.nodeId);
      if(route&&acceptFollowedLeg(straight,route.reduce((n,s)=>n+approachLength(s.coordinates),0))){appendFollowed(route);return;}}
    if(effectiveNetwork&&straight>1){client.current??=new ApproachNetworkClient();
      try{const result=await client.current.snap(effectiveNetwork,[last,point],FOLLOW_TOLERANCE_METRES);
        if(acceptFollowedLeg(straight,approachLength(result.section.coordinates))){appendFollowed([{...result.section,radiusMetres:FOLLOW_TOLERANCE_METRES}]);return;}}
      catch{/* No mapped path carries this leg: it is new drawing. */}}
    addFree();
  };
  const queue=useRef(Promise.resolve());
  const pick=(coordinate:ApproachCoordinate)=>{if(insert){insertPoint(coordinate);return;}
    setClassifying(true);queue.current=queue.current.then(()=>classify(coordinate)).catch(e=>setError(e instanceof Error?e.message:String(e)))
      .finally(()=>{if(mounted.current)setClassifying(false);});};
  /** Replace a followed section with the user's own straight line, or try to follow a mapped path along a drawn one. */
  const ownLine=(index:number)=>change(h=>changeApproachDrawing(h,d=>{const s=d.sections[index]!,a=s.coordinates[0]!,b=s.coordinates.at(-1)!;
    d.sections.splice(index,1,{mode:'FREE',coordinates:[a,b],path:{...metadata(),sources:(authoring.sources??[authoring.source]).map(v=>({...v,recordedAt:new Date().toISOString()}))}});}));
  const followMapped=async(index:number)=>{const s=currentHistory.current.present.sections[index];if(!s||s.mode!=='FREE'||!effectiveNetwork)return;setClassifying(true);
    try{client.current??=new ApproachNetworkClient();const anchors=s.coordinates.length<=128?s.coordinates:[s.coordinates[0]!,s.coordinates.at(-1)!];
      const result=await client.current.snap(effectiveNetwork,anchors,FOLLOW_TOLERANCE_METRES);
      change(h=>changeApproachDrawing(h,d=>{d.sections.splice(index,1,{...result.section,radiusMetres:FOLLOW_TOLERANCE_METRES});}));}
    catch(e){setError(e instanceof Error?e.message:'No mapped path follows this section.');}finally{if(mounted.current)setClassifying(false);}};
  const finishActive=(h=currentHistory.current)=>{if(h.present.anchors.length<2)return h;
    if(mode==='FREE'&&!h.present.activePath)h=changeApproachDrawing(h,d=>{d.activePath={...metadata(),sources:[{sourceId:'legacy-drawing',edition:'unknown',kind:'UNKNOWN',permission:'UNKNOWN',recordedAt:new Date().toISOString()}]};});
    return commitApproachSection(h,mode,candidate);};
  const save=async()=>{setSaving(true);setError(undefined);
    try{const completed=finishActive(),sections=completeApproachDrawing(completed.present,start,end),last=sections.at(-1)!.coordinates.at(-1)!;
      if(sectorBoundary&&nearestSectorBorder(sectorBoundary.footprint,last).distanceMetres>.02)throw Error('Finish the approach on the selected sector boundary before saving.');
      await onSave(sections);}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:String(e));}
    finally{if(mounted.current)setSaving(false);}
  };
  const coordinates=[...history.present.sections.flatMap(s=>s.coordinates),...history.present.anchors];
  const active=history.present.anchors,summary=drawingSummary(history.present.sections,active,existing);
  const sectorJoin=sectorBoundary&&coordinates.length?nearestSectorBorder(sectorBoundary.footprint,coordinates.at(-1)!):undefined;
  return <Space direction="vertical" className="approach-drawing-editor" style={{width:'100%'}}>
    {error?<Alert type="warning" showIcon message={tm(error)}/>:null}
    <Typography.Text>{t('Place points along the way. Where a RockDev trail or a mapped path exists, the drawing follows it; elsewhere your points become a new RockDev trail.')}</Typography.Text>
    {sectorBoundary?<Alert type="info" message={t('Required destination: {name} sector boundary',{name:sectorBoundary.name})} description={t('Parking attachment at the other end is optional.')}/>:null}
    <Space wrap>
      <Button disabled={!history.past.length||saving} onClick={()=>change(undoApproachDrawing)}>{t('Undo')}</Button>
      <Button disabled={!history.future.length||saving} onClick={()=>change(redoApproachDrawing)}>{t('Redo')}</Button>
      <Button disabled={saving||classifying||active.length<2||mode==='FOLLOW'&&!candidate} onClick={()=>change(h=>finishActive(h))}>{t('Finish section and continue')}</Button>
    </Space>
    <ApproachMap {...(catalog?{catalog}:{})} online={online} center={start??coordinates[0]??[-9,38.5]} drawing={history.present} readOnly={saving}
      {...(candidate?{candidate}:{})} {...(sectorBoundary?{footprint:sectorBoundary.footprint}:{})} free={mode==='FREE'} freeFinalEndpoint={!end} freeStart={!start} existing={[...existing]}
      endpoints={[...(start?[{id:'start',name:'Parking start',coordinate:start}]:[]),...(end?[{id:'end',name:'Shared join',coordinate:end}]:[])]}
      onPick={pick} onDrag={(section,vertex,coordinate)=>change(h=>{
        const next=dragFreeApproachVertex(h,section,vertex,coordinate,!end,!start);
        if(section===-1&&next.present.activePath){next.present.activePath=revisedPath(next.present.activePath);for(const source of authoring.sources??[authoring.source])if(!next.present.activePath.sources.some(s=>s.sourceId===source.sourceId&&s.edition===source.edition))next.present.activePath.sources.push(source);}
        if(section>=0){const s=next.present.sections[section];if(s?.mode==='FREE'){
          const previous=initialSections.find(v=>v.mode==='FREE'&&v.path?.segmentId===s.path?.segmentId);
          s.path??=metadata();if(previous?.mode==='FREE'&&previous.path)s.path.revision=previous.path.revision+1;
          for(const source of authoring.sources??[authoring.source])if(!s.path.sources.some(v=>v.sourceId===source.sourceId&&v.edition===source.edition))s.path.sources.push(source);
        }}return next;
      })}/>
    {mode==='FREE'&&active.length?<Space wrap>
      <Select aria-label={t('Selected path point')} value={Math.min(selected,active.length-1)} onChange={setSelected}
        options={active.map((_p,i)=>({value:i,label:t('Point {number}',{number:i+1})}))}/>
      <Button type={insert?'primary':'default'} onClick={()=>setInsert(!insert)}>{t(insert?'Cancel insert':'Insert after point')}</Button>
      <Button disabled={!!start&&selected===0||!!history.present.sections.length&&selected===0} onClick={()=>change(h=>changeApproachDrawing(h,d=>{const index=Math.min(selected,d.anchors.length-1);d.anchors.splice(index,1);d.anchorNodeIds!.splice(index,1);d.activeOsm?.nodeIds.splice(index,1);if(d.activePath)d.activePath=revisedPath(d.activePath);}))}>{t('Remove point')}</Button>
      {purpose==='trail'?<Button disabled={active.length<3} onClick={()=>{if(active.at(-1)?.[0]===coordinates[0]?.[0]&&active.at(-1)?.[1]===coordinates[0]?.[1])change(h=>changeApproachDrawing(h,d=>{d.anchors.pop();d.anchorNodeIds!.pop();d.activeOsm?.nodeIds.pop();if(d.activePath)d.activePath=revisedPath(d.activePath);}));else pick(coordinates[0]!);}}>{t(active.at(-1)?.[0]===coordinates[0]?.[0]&&active.at(-1)?.[1]===coordinates[0]?.[1]?'Open loop':'Close loop')}</Button>:null}
    </Space>:null}
    {insert?<Typography.Text role="status">{t('Click the map to insert the next point.')}</Typography.Text>:null}
    {routing||classifying?<Typography.Text role="status">{t('Finding the mapped path…')}</Typography.Text>:null}
    <Typography.Text role="status" className="drawing-summary">{t('{followed} on existing paths · {fresh} new',{followed:metresLabel(summary.followed),fresh:metresLabel(summary.fresh)})}</Typography.Text>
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
    <Space wrap>
      {end?<Button disabled={saving} onClick={()=>pick(end)}>{t('Finish at exact shared join')}</Button>:null}
      {sectorJoin?<Button disabled={saving||sectorJoin.distanceMetres<=.02} onClick={()=>pick(sectorJoin.coordinate)}>{t('Finish on sector boundary')} · {Math.round(sectorJoin.distanceMetres)} m</Button>:null}
      <Button type="primary" loading={saving} disabled={disabled||routing||classifying||coordinates.length<2||mode==='FOLLOW'&&active.length>1&&!candidate}
        onClick={()=>void save()}>{t(purpose==='trail'?(online?'Save trail':'Save on this device'):'Save complete path')}</Button>
    </Space>
    {summary.fresh>0?<Typography.Text type="secondary">{t('Saving creates {metres} of new RockDev trail. You can add its OpenStreetMap details and contribute it later.',{metres:metresLabel(summary.fresh)})}</Typography.Text>:null}
  </Space>;
}

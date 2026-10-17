import {SharedPathPicker} from './SharedPathPicker.js';
import {PathEvidenceForm} from './PathEvidenceForm.js';
import {PathTrackPanel} from './PathTrackPanel.js';
import {useLanguage} from './language.js';
import {useContext,useEffect,useRef,useState} from 'react';
import {Alert,Button,InputNumber,Segmented,Select,Space,Typography} from 'antd';
import {approachLength,joinApproachCoordinates,nearestSectorBorder,pathDifficulty,type PathSectionMetadata,type ApproachCoordinate,type ApproachNetworkBindingSchema,type ApproachSection,type ApproachFollowSectionSchema,type RockdevMapCatalog} from '@topomare/rockdev-contracts';
import type {z} from 'zod';
import {ApproachMap} from './ApproachMap.js';
import {ApproachNetworkClient,loadCurrentApproachNetwork} from './approach-network-client.js';
import {PathAuthoringContext} from './path-authoring-context.js';
import {addApproachAnchor,approachDrawingHistory,commitApproachSection,completeApproachDrawing,dragFreeApproachVertex,
  redoApproachDrawing,undoApproachDrawing,changeApproachDrawing,type ApproachDrawingHistory} from './approach-drawing.js';
import {saveApproachSnapRadius} from './shared-access-api.js';

/** The same ordered-section editor is used by stand-alone trails and approaches. */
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
  const mode=history.present.mode??(purpose==='approach'?'FOLLOW':'FREE');
  const [loadedNetwork,setLoadedNetwork]=useState<z.infer<typeof ApproachNetworkBindingSchema>|null>(null);
  const effectiveNetwork=network??loadedNetwork;
  useEffect(()=>{if(!online||network)return;const abort=new AbortController();void loadCurrentApproachNetwork(abort.signal).then(setLoadedNetwork).catch(()=>undefined);return()=>abort.abort();},[online,network]);
  const [radius,setRadius]=useState(initialRadius),[candidate,setCandidate]=useState<z.infer<typeof ApproachFollowSectionSchema>>(),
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
  const pick=(coordinate:ApproachCoordinate)=>change(h=>{
    let next=insert?changeApproachDrawing(h,d=>{const index=Math.min(selected+1,d.anchors.length);d.anchors.splice(index,0,coordinate);d.anchorNodeIds!.splice(index,0,crypto.randomUUID());d.activeOsm?.nodeIds.splice(index,0,null);}):addApproachAnchor(h,coordinate);
    if(mode==='FREE'&&next!==h){const d=next.present;
      d.activePath=revisedPath(d.activePath??metadata());for(const source of authoring.sources??[authoring.source])if(!d.activePath.sources.some(s=>s.sourceId===source.sourceId&&s.edition===source.edition))d.activePath.sources.push({...source,recordedAt:new Date().toISOString()});
    }
    setSelected(insert?selected+1:next.present.anchors.length-1);setInsert(false);return next;
  });
  const finishActive=(h=currentHistory.current)=>{if(h.present.anchors.length<2)return h;
    if(mode==='FREE'&&!h.present.activePath)h=changeApproachDrawing(h,d=>{d.activePath={...metadata(),sources:[{sourceId:'legacy-drawing',edition:'unknown',kind:'UNKNOWN',permission:'UNKNOWN',recordedAt:new Date().toISOString()}]};});
    return commitApproachSection(h,mode,candidate);};
  const switchMode=(next:'FREE'|'FOLLOW')=>change(h=>{
    if(mode==='FOLLOW'&&next==='FREE'&&!candidate)return changeApproachDrawing(h,d=>{d.mode='FREE';d.activePath??=metadata();});
    const result=finishActive(h);return changeApproachDrawing(result,d=>{d.mode=next;});
  });
  const save=async()=>{setSaving(true);setError(undefined);
    try{const completed=finishActive(),sections=completeApproachDrawing(completed.present,start,end),last=sections.at(-1)!.coordinates.at(-1)!;
      if(sectorBoundary&&nearestSectorBorder(sectorBoundary.footprint,last).distanceMetres>.02)throw Error('Finish the approach on the selected sector boundary before saving.');
      await onSave(sections);}
    catch(e){if(mounted.current)setError(e instanceof Error?e.message:String(e));}
    finally{if(mounted.current)setSaving(false);}
  };
  const coordinates=[...history.present.sections.flatMap(s=>s.coordinates),...history.present.anchors];
  const active=history.present.anchors;
  const sectorJoin=sectorBoundary&&coordinates.length?nearestSectorBorder(sectorBoundary.footprint,coordinates.at(-1)!):undefined;
  return <Space direction="vertical" className="approach-drawing-editor" style={{width:'100%'}}>
    {error?<Alert type="warning" showIcon message={tm(error)}/>:null}
    <Segmented value={mode} disabled={saving} options={[{value:'FOLLOW',label:t('Follow mapped paths')},{value:'FREE',label:t('Draw new section')}]}
      onChange={value=>switchMode(value as typeof mode)}/>
    <Typography.Text>{t('Click points along the path in order. Each new point joins the previous one automatically. Switch tools to continue from the last point.')}</Typography.Text>
    <Typography.Text type="secondary">{t('Set facts for each physical section. Finish a section where difficulty or surface changes, then continue drawing.')}</Typography.Text>
    {sectorBoundary?<Alert type="info" message={t('Required destination: {name} sector boundary',{name:sectorBoundary.name})} description={t('Parking attachment at the other end is optional.')}/>:null}
    <Space wrap>
      {mode==='FOLLOW'?<label>{t('Snap radius (metres)')}<InputNumber aria-label={t('Snap radius in metres')} min={1} max={100} value={radius}
        onChange={value=>{if(value!==null)setRadius(value);}} onBlur={()=>{void (async()=>{
          if(online)await saveApproachSnapRadius(radius);await onRadiusSave?.(radius);
        })().catch(e=>setError(e instanceof Error?e.message:String(e)));}}/></label>:null}
      <Button disabled={!history.past.length||saving} onClick={()=>change(undoApproachDrawing)}>{t('Undo')}</Button>
      <Button disabled={!history.future.length||saving} onClick={()=>change(redoApproachDrawing)}>{t('Redo')}</Button>
      <Button disabled={saving||active.length<2||mode==='FOLLOW'&&!candidate} onClick={()=>change(h=>finishActive(h))}>{t('Finish section and continue')}</Button>
    </Space>
    <ApproachMap {...(catalog?{catalog}:{})} online={online} center={start??coordinates[0]??[-9,38.5]} drawing={history.present} readOnly={saving}
      {...(candidate?{candidate}:{})} {...(sectorBoundary?{footprint:sectorBoundary.footprint}:{})} free={mode==='FREE'} freeFinalEndpoint={!end} freeStart={!start} {...(mode==='FOLLOW'?{radiusMetres:radius}:{})}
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
    {routing?<Typography.Text role="status">{t('Finding the mapped path…')}</Typography.Text>:null}
    <Typography.Text>{Math.round(approachLength(coordinates))} m · {coordinates.length} {t('points')}</Typography.Text>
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
      <Button type="primary" loading={saving} disabled={disabled||routing||coordinates.length<2||mode==='FOLLOW'&&active.length>1&&!candidate}
        onClick={()=>void save()}>{t(purpose==='trail'?(online?'Save trail':'Save on this device'):'Save complete path')}</Button>
    </Space>
  </Space>;
}

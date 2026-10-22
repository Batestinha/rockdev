import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {TrailFieldsSchema,trailFields,trailGeometryFromSections,type ApproachSection,type TrailRecord,type RockdevOfflineTrailOperation} from '@topomare/rockdev-contracts';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {loadTrail,loadTrailPage,mergeTrails,saveTrail,splitTrail,TrailRequestError} from './trail-api.js';
import {newBranchDraft,newTrailDraft,trailDrawingCoordinates,TrailDraftSchema,type TrailDraft} from './trail-drawing.js';
import {trailJournalRecords,type TrailJournalItem} from './offline-trails.js';
import {authoredTrailFeatures} from './trail-map.js';
import type {OsmViewport} from './osm-overlay-features.js';

const EMPTY_TRAILS:TrailRecord[]=[];
export function useAuthoredTrails(active:boolean,viewport:OsmViewport|undefined,initialOpen=false){
  const offline=useRockdevOffline(),actor=offline.actorId,key='rockdev:authored-trails:'+actor;
  const [enabled,setEnabled]=useState(()=>{try{return localStorage.getItem(key)!=='false';}catch{return true;}});
  const [open,setOpen]=useState(initialOpen),[editing,setEditing]=useState(false),[draft,setDraft]=useState<TrailDraft>(),[selectedId,setSelectedId]=useState<string>();
  const [records,setRecords]=useState<TrailRecord[]>([]),[searchRecords,setSearchRecords]=useState<TrailRecord[]>([]),[search,setSearch]=useState('');
  const [selectedRecord,setSelectedRecord]=useState<TrailRecord>(),[revision,refresh]=useState(0),[busy,setBusy]=useState(false);
  const [loadError,setLoadError]=useState<string>(),[error,setError]=useState<string>(),[notice,setNotice]=useState<string>(),[limited,setLimited]=useState(false),[searchLimited,setSearchLimited]=useState(false);
  const [conflict,setConflict]=useState<{current:TrailRecord;item?:TrailJournalItem}>(),[draftSaved,setDraftSaved]=useState(false);
  const draftRef=useRef(draft);draftRef.current=draft;
  const write=useRef(Promise.resolve()),generation=useRef(0),retry=useRef<{signature:string;operation:RockdevOfflineTrailOperation}|undefined>(undefined),inspectGeneration=useRef(0);
  const viewKey=viewport?JSON.stringify([Math.max(-180,viewport.west),Math.max(-85,viewport.south),Math.min(180,viewport.east),Math.min(85,viewport.north)]):'';
  const saved=(offline.snapshot?.workspace.schemaVersion===15||offline.snapshot?.workspace.schemaVersion===16)?offline.snapshot.workspace.trails.records:EMPTY_TRAILS;
  useEffect(()=>{setRecords([]);setSearchRecords([]);setSelectedRecord(undefined);setSelectedId(undefined);setDraft(undefined);setOpen(initialOpen);setEditing(false);
    try{setEnabled(localStorage.getItem(key)!=='false');}catch{setEnabled(true);}generation.current++;},[actor,key]);
  useEffect(()=>{
    // A delayed unlock read must not resurrect a drawing discarded meanwhile.
    if(!offline.unlocked)return;let live=true;const request=generation.current;
    void offline.readTrailDraft().then(value=>{if(live&&request===generation.current&&value)setDraft(current=>current??value);}).catch(cause=>{if(live&&request===generation.current)setError(String(cause));});
    return()=>{live=false;};
  },[offline.unlocked,offline.readTrailDraft]);
  useEffect(()=>{
    setDraftSaved(false);if(!offline.unlocked||!draft)return;
    const captured=draft,request=generation.current;
    const timer=setTimeout(()=>{write.current=write.current.catch(()=>undefined).then(async()=>{
      if(request!==generation.current)return;
      const previous=await offline.readTrailDraft();
      if(request!==generation.current)return;
      if(previous&&previous.trailId!==captured.trailId)throw Error('Another drawing is retained on this device. Finish or discard it before replacing it.');
      await offline.saveTrailDraft(captured);if(request===generation.current&&draftRef.current===captured)setDraftSaved(true);
    }).catch(cause=>{if(request===generation.current)setError(cause instanceof Error?cause.message:String(cause));});},250);
    return()=>clearTimeout(timer);
  },[draft,offline.unlocked,offline.readTrailDraft,offline.saveTrailDraft]);
  useEffect(()=>{
    if(!draft||draftSaved)return;const warn=(event:BeforeUnloadEvent)=>{event.preventDefault();event.returnValue='';};
    window.addEventListener('beforeunload',warn);return()=>window.removeEventListener('beforeunload',warn);
  },[draft,draftSaved]);
  useEffect(()=>{
    if(!offline.online||!active||!enabled||!viewKey)return;
    const abort=new AbortController(),bbox=JSON.parse(viewKey) as number[];
    const timer=setTimeout(()=>{void (async()=>{
      const next:TrailRecord[]=[];let cursor:string|undefined;
      for(let page=0;page<5;page++){
        const result=await loadTrailPage({bbox,...(cursor?{cursor}:{})},abort.signal);next.push(...result.records);
        cursor=result.nextCursor??undefined;if(!cursor)break;
      }
      abort.signal.throwIfAborted();setRecords(next);setLoadError(undefined);setLimited(!!cursor);
    })().catch(cause=>{if(!abort.signal.aborted)setLoadError(cause instanceof Error?cause.message:'Trails could not load.');});},200);
    return()=>{clearTimeout(timer);abort.abort();};
  },[active,enabled,offline.online,viewKey,revision]);
  useEffect(()=>{
    if(!open||!search.trim()||!offline.online){setSearchRecords([]);setSearchLimited(false);return;}
    const abort=new AbortController(),timer=setTimeout(()=>{void loadTrailPage({search:search.trim()},abort.signal).then(page=>{
      setSearchRecords(page.records);setSearchLimited(!!page.nextCursor);
    }).catch(cause=>{if(!abort.signal.aborted)setError(String(cause));});},250);
    return()=>{clearTimeout(timer);abort.abort();};
  },[open,search,offline.online,revision]);
  const items=useMemo(()=>{
    const current=new Map<string,TrailRecord>();
    for(const record of [...saved,...(offline.online?records:[]),...searchRecords,...(selectedRecord?[selectedRecord]:[])])
      if(!current.has(record.trailId)||current.get(record.trailId)!.revision<=record.revision)current.set(record.trailId,record);
    return trailJournalRecords([...current.values()],offline.queue,actor);
  },[saved,records,searchRecords,selectedRecord,offline.online,offline.queue,actor]);
  const visibleItems=useMemo(()=>items.filter(item=>(!item.record.retiredAt||item.status==='REVIEW')&&(!search.trim()||(item.record.name??'').toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()))),[items,search]);
  const rendered=useMemo(()=>authoredTrailFeatures(enabled?items.filter(item=>!item.record.retiredAt).map(item=>item.record):[],viewport?.zoom??12),[enabled,items,viewport?.zoom]);
  const selected=items.find(item=>item.record.trailId===selectedId);
  const toggle=useCallback((value:boolean)=>{setEnabled(value);try{localStorage.setItem(key,String(value));}catch{}},[key]);
  const begin=()=>{setDraft(value=>value??newTrailDraft());setConflict(undefined);setOpen(true);setEditing(true);setError(undefined);};
  const inspect=useCallback((id:string)=>{
    setSelectedId(id);setOpen(true);setEditing(false);setConflict(undefined);
    if(offline.online&&items.find(item=>item.record.trailId===id)?.operation?.kind!=='TRAIL_CREATE'){const request=++inspectGeneration.current;void loadTrail(id).then(record=>{if(request===inspectGeneration.current)setSelectedRecord(record);})
      .catch(cause=>setError(cause instanceof Error?cause.message:String(cause)));}
  },[offline.online,items]);
  const edit=(item:TrailJournalItem)=>{
    if(draft&&draft.trailId!==item.record.trailId){setNotice('Finish or discard the retained drawing before editing another trail.');return;}
    if(item.status==='REVIEW'){void review(item);return;}
    setDraft(value=>value??newTrailDraft(item.record));setEditing(true);setOpen(true);setConflict(undefined);setError(undefined);
  };
  const branch=(item:TrailJournalItem,from:[number,number])=>{
    if(draft){setNotice('Finish or discard the retained drawing before drawing a branch.');return;}
    setDraft(newBranchDraft(item.record,from));setEditing(true);setOpen(true);setConflict(undefined);setError(undefined);
  };
  /** Turn a just-started new drawing into a branch of the trail it starts on. */
  const branchInstead=async(item:TrailJournalItem,from:[number,number])=>{
    if(draftRef.current?.base)return;await clearDraft();
    setDraft(newBranchDraft(item.record,from));setEditing(true);setOpen(true);setSelectedId(item.record.trailId);
  };
  const clearDraft=async()=>{
    const id=draftRef.current?.trailId,request=++generation.current;
    if(offline.unlocked){write.current=write.current.catch(()=>undefined).then(async()=>{const retained=await offline.readTrailDraft();
      if(retained?.trailId===id)await offline.saveTrailDraft(undefined);});await write.current;}
    // Keep the drawing visible until its encrypted deletion is committed. A
    // reload after the UI clears must not interrupt the pending tombstone.
    if(request===generation.current){setDraft(current=>current?.trailId===id?undefined:current);setEditing(false);setConflict(undefined);setRecovery(undefined);retry.current=undefined;}
  };
  const execute=async(operation:RockdevOfflineTrailOperation,recovery?:{batchId:string;operationId:string;revisionKey:string})=>{
    const pending=items.find(item=>item.record.trailId===operation.trailId&&item.status!=='SYNCED');
    if(!offline.online||pending||recovery){await offline.queueTrailOperations([operation],recovery);
      setNotice('Trail changes saved on this device.');if(offline.online)void offline.sync().then(()=>refresh(value=>value+1));}
    else{const result=await saveTrail(operation);setSelectedRecord(result.record);setRecords(current=>[...current.filter(record=>record.trailId!==result.record.trailId),result.record]);
      setNotice('Trail saved.');if(offline.unlocked)void offline.saveTrailsOffline([result.record.trailId]).catch(()=>setNotice('Trail saved. Download it again to refresh the offline copy.'));}
    setSelectedId(operation.trailId);refresh(value=>value+1);
  };
  const save=async(recovery?:{batchId:string;operationId:string;revisionKey:string},sections?:ApproachSection[])=>{
    if(!draft)return;setBusy(true);setError(undefined);
    // A branch keeps every existing section of the trail and adds the newly drawn ones.
    const all=sections&&draft.branchFrom&&draft.base?.sections?[...draft.base.sections,...sections]:sections;
    try{const fields=TrailFieldsSchema.parse({name:draft.name,notes:draft.notes,difficulty:draft.difficulty,
        ...(all?{sections:all}:{}),geometry:all?trailGeometryFromSections(all):{type:'LineString',coordinates:trailDrawingCoordinates(draft.history.present)}});
      const signature=JSON.stringify([draft.trailId,draft.base?.revision,fields,recovery]);
      const operation=retry.current?.signature===signature?retry.current.operation:(!draft.base?
        {kind:'TRAIL_CREATE' as const,...fields,trailId:draft.trailId,operationId:crypto.randomUUID(),observedAt:new Date().toISOString()}:
        {kind:'TRAIL_UPDATE' as const,...fields,trailId:draft.trailId,expectedRevision:draft.base.revision,base:draft.base,
          operationId:crypto.randomUUID(),observedAt:new Date().toISOString()});
      retry.current={signature,operation};await execute(operation,recovery);await clearDraft();
    }catch(cause){if(cause instanceof TrailRequestError&&cause.current)setConflict({current:cause.current});
      setError(cause instanceof Error?cause.message:String(cause));}finally{setBusy(false);}
  };
  const review=async(item:TrailJournalItem)=>{
    if(!offline.online){setError('Reconnect to compare this draft with the current trail.');return;}
    if(draft&&draft.trailId!==item.record.trailId){setNotice('Finish or discard the retained drawing before reviewing another trail.');return;}
    setBusy(true);setError(undefined);try{
      const next=draft?{...draft}:newTrailDraft(item.record);if(item.operation&&'base' in item.operation)next.base=item.operation.base;
      let current:TrailRecord|undefined;
      try{current=await loadTrail(item.record.trailId);}catch(cause){
        if(!(cause instanceof TrailRequestError&&cause.status===404&&item.operation?.kind==='TRAIL_CREATE'))throw cause;
      }
      if(current){setSelectedRecord(current);setDraft({...next});setConflict({current,item});}
      else{const {base:_base,...drawing}=next;setDraft(drawing);setConflict(undefined);
        if(item.batchId&&item.operation)setRecovery({batchId:item.batchId,operationId:item.operation.operationId,revisionKey:'new'});
        setNotice('Review your retained drawing, then save it again with your current permissions.');}
      setEditing(true);setOpen(true);
    }catch(cause){setError(cause instanceof Error?cause.message:String(cause));}finally{setBusy(false);}
  };
  const acceptCurrentBase=()=>{
    if(!conflict||!draft)return;
    setDraft({...draft,base:conflict.current});setNotice('Current revision selected. Review your drawing, then save it.');
    // Keep the original failed receipt linked to its explicit replacement.
    if(conflict.item?.batchId&&conflict.item.operation)setRecovery({batchId:conflict.item.batchId,operationId:conflict.item.operation.operationId,revisionKey:String(conflict.current.revision)});
    setConflict(undefined);retry.current=undefined;
  };
  const [recovery,setRecovery]=useState<{batchId:string;operationId:string;revisionKey:string}>();
  const retire=async(item:TrailJournalItem)=>{setBusy(true);setError(undefined);
    try{await execute({kind:'TRAIL_RETIRE',trailId:item.record.trailId,expectedRevision:item.record.revision,base:item.record,
      operationId:crypto.randomUUID(),observedAt:new Date().toISOString()});}
    catch(cause){setError(cause instanceof Error?cause.message:String(cause));}finally{setBusy(false);}};
  // Joining and separating change several trails at once, so they need the server and are never queued offline.
  const restructure=async(work:()=>Promise<{record:TrailRecord;changed:TrailRecord[]}>,done:string)=>{
    if(!offline.online){setError('Reconnect to join or separate trails.');return false;}
    if(draft){setNotice('Finish or discard the retained drawing first.');return false;}
    setBusy(true);setError(undefined);
    try{const {record,changed}=await work(),all=[record,...changed];
      setRecords(current=>[...current.filter(r=>!all.some(a=>a.trailId===r.trailId)),...all]);
      setSelectedRecord(record);setSelectedId(record.trailId);setNotice(done);refresh(value=>value+1);
      if(offline.unlocked)void offline.saveTrailsOffline(all.filter(r=>!r.retiredAt).map(r=>r.trailId)).catch(()=>undefined);return true;}
    catch(cause){if(cause instanceof TrailRequestError&&cause.current)setSelectedRecord(cause.current);
      setError(cause instanceof Error?cause.message:String(cause));return false;}
    finally{setBusy(false);}
  };
  const merge=(target:TrailRecord,others:readonly TrailRecord[])=>restructure(async()=>{const result=await mergeTrails([target,...others]);
    return {record:result.record,changed:result.retired};},'Trails joined.');
  const split=(trail:TrailRecord,segmentIds:readonly string[])=>restructure(async()=>{const result=await splitTrail(trail,segmentIds);
    return {record:result.created,changed:[result.record]};},'Branch separated into its own trail.');
  const changeDraft=(value:TrailDraft|((previous:TrailDraft)=>TrailDraft))=>{
    setError(undefined);setDraft(previous=>{try{return TrailDraftSchema.parse(typeof value==='function'?(previous?value(previous):previous):value);}
      catch(cause){setError(cause instanceof Error?cause.message:String(cause));return previous;}});
  };
  return {enabled,toggle,open,setOpen,editing,setEditing,draft,changeDraft,draftSaved,selected,inspect,begin,edit,branch,review,merge,split,branchInstead,allRecords:items,
    busy,error,loadError,notice,search,setSearch,items:visibleItems,limited:limited||rendered.limited,searchLimited,
    features:rendered.features,conflict,acceptCurrentBase,
    saveSections:async(sections:ApproachSection[])=>{await save(recovery,sections);},save:async()=>{await save(recovery);},discard:async()=>{try{await clearDraft();setRecovery(undefined);}catch(cause){setError(String(cause));}},
    saveAsNew:async()=>{if(!draft)return;try{await clearDraft();const {base:_base,...fields}=draft;setDraft({...fields,trailId:crypto.randomUUID()});setEditing(true);setRecovery(undefined);}catch(cause){setError(String(cause));}},
    retire,download:async(ids:readonly string[])=>{setBusy(true);try{await offline.saveTrailsOffline(ids);setNotice('Trails saved for offline use.');}
      catch(cause){setError(cause instanceof Error?cause.message:String(cause));}finally{setBusy(false);}},
    refresh:()=>refresh(value=>value+1),online:offline.online,unlocked:offline.unlocked,canCapture:offline.canCaptureTrail()};
}
export type AuthoredTrailsModel=ReturnType<typeof useAuthoredTrails>;

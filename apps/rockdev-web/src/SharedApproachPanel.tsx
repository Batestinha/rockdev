import {unmappedAccessForPlaces} from '@topomare/rockexplorer/climbing/access-notes';
import {approachDisplayName,useExplorerLanguage,UnmappedAccessCards,AccessCard,UnverifiedTag,fieldVerification,ApproachPassageBadges,ApproachPassageList,readApproachPassages} from '@topomare/rockexplorer';
import {requestWorkspaceOpen} from './workspace-open.js';
import {WorkflowSection} from './WorkflowSurface.js';
import {ApproachEditorDraftSchema,type ApproachEditorDraft} from './approach-editor-draft.js';
import {discardWorkspaceDraft,readWorkspaceDraft,saveWorkspaceDraft} from './workspace-draft-registry.js';
import {ApproachEditorSurface} from './workspace-approach-map.js';
import {useLanguage} from './language.js';
import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {Alert,Button,Card,Checkbox,Dropdown,Empty,Input,InputNumber,Modal,Popconfirm,Select,Space,Tag,Typography} from 'antd';
import {ArrowDownToLine,EllipsisVertical,MoreHorizontal,Navigation,ParkingCircle,Pencil,Plus,RefreshCw,Share2,Trash2} from 'lucide-react';
import {RockdevOfflineApproachOperationV11Schema,SectorApproachV3Schema,RockdevParkingContextV3Schema,approachLength,approachDistanceCharacteristic,matchesApproachPathFiltersV3,type ApproachRecordV3,type ApproachCoordinate,type ApproachPathRecordV3,type ApproachSection,type CharacteristicStars,type RockdevAccessPlaceResponseV3,type RockdevMapCatalog,type RockdevOfflineApproachOperationV11} from '@topomare/rockdev-contracts';
import {type RockdevPlaceV5} from './current-places.js';
import type {z} from 'zod';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {approachJournalDraftsV3} from './offline-approach-drafts-v3.js';
import {ApproachMap} from './ApproachMap.js';
import {ApproachDrawingEditor} from './ApproachDrawingEditor.js';
import {ApproachOwnersEditor} from './ApproachOwnersEditor.js';
import {HistoricalApproaches} from './HistoricalApproaches.js';
import {attachApproachDrawingStart,type ApproachDrawingHistory} from './approach-drawing.js';
import {loadSharedPlaceAccess,loadSharedParkingContext,submitSharedApproachOperation} from './shared-access-api.js';
import {loadMapCatalog} from './map-catalog-api.js';
import {downloadApproachFile,exportApproachGpx,parkingDrivingLinks,shareApproachFile} from './approach-export.js';
import {generatedEnd,sectorPresentedPath} from './approach-sector-clip.js';
import {characteristicStarOptions} from './TopoProblemDetails.js';
import {ApproachMetrics} from './ApproachMetrics.js';
import {themedConfirm} from './antd-feedback.js';

type Owner=z.infer<typeof SectorApproachV3Schema>;
type Alternative={approach:ApproachRecordV3;owner:Owner;path:ApproachPathRecordV3};
type EditPath=Extract<ApproachEditorDraft,{kind:'EDIT'}>['value'];
type NewPath=Extract<ApproachEditorDraft,{kind:'NEW'}>['value'];
type PointEdit={id:string;name:string;coordinate?:ApproachCoordinate;notes:string;revision?:number};
const associationKey=(value:{approachId:string;pathId:string})=>`${value.approachId}:${value.pathId}`;
const ownerKey=(value:{sectorId:string;pathId:string})=>`${value.sectorId}:${value.pathId}`;

/** The owner's stored end when it is not on the sector border (core 2.5.1): the shared card says so. */
function approachBorder(path:ApproachPathRecordV3):{outcome:'UNREACHED';gapMetres:number|null}|{outcome:'STARTS_INSIDE'}|undefined{
  const terminal=path.terminal;
  return terminal?.outcome==='UNREACHED'?{outcome:'UNREACHED',gapMetres:terminal.gapMetres??null}:terminal?.outcome==='STARTS_INSIDE'?{outcome:'STARTS_INSIDE'}:undefined;
}

export function SharedApproachPanel({place,online,canEdit,onChanged,initialAccess,onAccess,onShowAllAccess,onRoute}:{
  place:RockdevPlaceV5;online:boolean;canEdit:boolean;onChanged:()=>void;initialAccess?:RockdevAccessPlaceResponseV3;
  onAccess?:(access:RockdevAccessPlaceResponseV3)=>void;onShowAllAccess?:()=>void;onRoute?:(coordinate:ApproachCoordinate)=>void;
}){
  const {t,tm}=useLanguage(),offline=useRockdevOffline(),explorerT=useExplorerLanguage().t;
  const [server,setServer]=useState<RockdevAccessPlaceResponseV3|undefined>(initialAccess),[catalog,setCatalog]=useState<RockdevMapCatalog>();
  const [error,setError]=useState<string>(),[notice,setNotice]=useState<string>(),[loading,setLoading]=useState(false),[busy,setBusy]=useState(false);
  const [newPath,setNewPath]=useState<NewPath>(),[editing,setEditing]=useState<EditPath>(),[point,setPoint]=useState<PointEdit>();
  const [retainedReady,setRetainedReady]=useState<string>(),draftWrites=useRef(Promise.resolve());
  const currentDraft=useRef<ApproachEditorDraft|undefined>(undefined);currentDraft.current=editing?{kind:'EDIT',value:editing}:newPath?{kind:'NEW',value:newPath}:undefined;
  const retainedPlace=useRef(place.placeId);
  useEffect(()=>{if(retainedPlace.current!==place.placeId){retainedPlace.current=place.placeId;currentDraft.current=undefined;setNewPath(undefined);setEditing(undefined);setOpenDrawing(false);}
    if(!offline.unlocked)return;let cancelled=false;setRetainedReady(undefined);
    void offline.readApproachDraft(place.placeId).then(value=>{if(cancelled)return;if(value&&!currentDraft.current){if(value.kind==='NEW')setNewPath(value.value);else setEditing(value.value);setNotice('An unfinished approach drawing is saved on this device.');}setRetainedReady(place.placeId);}).catch(e=>setError(String(e)));
    return()=>{cancelled=true;};
  },[offline.unlocked,place.placeId,offline.readApproachDraft]);
  useEffect(()=>{if(!offline.unlocked||retainedReady!==place.placeId)return;const value=currentDraft.current;
    draftWrites.current=draftWrites.current.then(()=>offline.saveApproachDraft(place.placeId,value)).catch(e=>setError(String(e)));
  },[newPath,editing,retainedReady,offline.unlocked,place.placeId,offline.saveApproachDraft]);
  // My work lists unfinished drawings from the device draft store, which needs no unlocking.
  const [draftListReady,setDraftListReady]=useState<string>();
  const draftId=`approach:${place.placeId}`;
  useEffect(()=>{const actor=offline.actorId;if(!actor)return;let cancelled=false;setDraftListReady(undefined);
    void readWorkspaceDraft<ApproachEditorDraft>(actor,draftId).then(stored=>{if(cancelled)return;
      const parsed=stored?ApproachEditorDraftSchema.safeParse(stored.payload):undefined;
      if(parsed?.success&&!currentDraft.current){if(parsed.data.kind==='NEW')setNewPath(parsed.data.value);else setEditing(parsed.data.value);setNotice('An unfinished approach drawing is saved on this device.');}
      setDraftListReady(place.placeId);}).catch(()=>{if(!cancelled)setDraftListReady(place.placeId);});
    return()=>{cancelled=true;};
  },[offline.actorId,draftId,place.placeId]);
  useEffect(()=>{const actor=offline.actorId;if(!actor||draftListReady!==place.placeId)return;const value=currentDraft.current;
    const drawn=value&&(value.kind==='EDIT'||(value.value.history?.present.anchors.length??0)>0||(value.value.history?.present.sections.length??0)>0);
    if(!drawn){void discardWorkspaceDraft(actor,draftId).catch(()=>undefined);return;}
    const timer=window.setTimeout(()=>void saveWorkspaceDraft({id:draftId,actorId:actor,kind:'APPROACH',title:value.kind==='NEW'&&value.value.name?value.value.name:`${t('Approach')} · ${place.name}`,updatedAt:new Date().toISOString(),
      resume:{panel:'paths',place:place.placeId,pathView:'approaches'},payload:value}).catch(()=>undefined),500);
    return()=>window.clearTimeout(timer);
  },[newPath,editing,draftListReady,offline.actorId,draftId,place.placeId,place.name,t]);
  const [openDrawing,setOpenDrawing]=useState(false),[openPoint,setOpenPoint]=useState(false),[rankOpen,setRankOpen]=useState(false),
    [tiers,setTiers]=useState<Record<string,number|null>>({});
  const [details,setDetails]=useState<{approachId:string;pathId:string;name:string;notes:string;steepness?:CharacteristicStars;safety?:CharacteristicStars;
    geometryRevision:number;characteristicsRevision:number;
    exposure?:'LOW'|'MODERATE'|'HIGH'|null;exposureReviewed?:boolean;exposureEdited?:boolean;characteristicsEdited?:boolean}>();
  const [retry,setRetry]=useState<RockdevOfflineApproachOperationV11>(),[membership,setMembership]=useState<ApproachRecordV3>(),
    [membershipOpen,setMembershipOpen]=useState(false),[parkingContext,setParkingContext]=useState<z.infer<typeof RockdevParkingContextV3Schema>>(),
    [pointLoading,setPointLoading]=useState(false);
  const [pathFilters,setPathFilters]=useState<Partial<Record<'APPROACH_DISTANCE'|'APPROACH_STEEPNESS'|'APPROACH_SAFETY',CharacteristicStars[]>>>({});
  const workspace=offline.snapshot?.workspace,saved=(workspace?.schemaVersion===14||(workspace?.schemaVersion===15||workspace?.schemaVersion===16))?workspace:undefined;
  const drafts=useMemo(()=>saved?approachJournalDraftsV3(saved.access,offline.queue,offline.actorId):undefined,[saved,offline.queue,offline.actorId]);
  const relatedDrafts=drafts?.retained.filter(({operation})=>operation.kind==='APPROACH_CREATE'?
    operation.owners.some(owner=>owner.sectorId===place.placeId):'approachId' in operation?
      drafts.access.approaches.some(approach=>approach.approachId===operation.approachId&&approach.owners.some(owner=>owner.sectorId===place.placeId)):
      operation.kind==='APPROACH_PREFERENCES'?operation.sectorId===place.placeId:true)??[];
  const local=!online||relatedDrafts.length>0,access=local?drafts?.access:undefined;
  const approaches=(access?.approaches??server?.approaches??[]).filter(approach=>!approach.retiredAt&&
    approach.owners.some(owner=>owner.sectorId===place.placeId&&!owner.retiredAt));
  const alternatives:Alternative[]=approaches.flatMap(approach=>approach.owners.filter(owner=>owner.sectorId===place.placeId&&!owner.retiredAt)
    .map(owner=>({approach,owner,path:approach.paths.find(path=>path.pathId===owner.pathId)!})));
  // The outline the map draws: approaches are presented ending on it, and measured that way.
  const sectorOutline=place.kind==='SECTOR'?place.footprint:undefined;
  const filters=(['APPROACH_DISTANCE','APPROACH_STEEPNESS','APPROACH_SAFETY'] as const).flatMap(key=>
    pathFilters[key]?.length?[{key,acceptedStars:pathFilters[key]!}]:[]);
  const visible=alternatives.filter(item=>matchesApproachPathFiltersV3(item.path,filters));
  const parkings=(access?.parkings??server?.parkings??[]).filter(parking=>!parking.tombstonedAt),contexts=access?.ownerContext??server?.ownerContext??[];
  const unmapped=unmappedAccessForPlaces(access?.unmapped??server?.unmapped??{parkings:[],approaches:[]},new Set([place.placeId]));
  const preferenceRevision=access?.sectorPreferences.find(preference=>preference.sectorId===place.placeId)?.revision??server?.preferenceRevision??undefined;
  const network=online&&server?server.network:saved?.access.currentNetwork??null,mapCatalog=catalog??saved?.mapCatalog??undefined;
  const editable=online?canEdit:offline.canCapture('rockdev.curate'),alive=useRef(true),reloadGeneration=useRef(0),
    reloadAbort=useRef<AbortController|undefined>(undefined);
  useEffect(()=>{alive.current=true;return()=>{alive.current=false;reloadAbort.current?.abort();};},[]);
  const reload=useCallback(async()=>{reloadAbort.current?.abort();const generation=++reloadGeneration.current;
    if(!online)return;const controller=new AbortController();reloadAbort.current=controller;setLoading(true);
    try{const value=await loadSharedPlaceAccess(place.placeId,controller.signal);if(alive.current&&generation===reloadGeneration.current){setServer(value);onAccess?.(value);}}
    catch(cause){if(alive.current&&!controller.signal.aborted)setError(cause instanceof Error?cause.message:String(cause));}
    finally{if(alive.current&&generation===reloadGeneration.current)setLoading(false);}},[online,place.placeId,onAccess]);
  useEffect(()=>{if(initialAccess?.placeId===place.placeId)setServer(initialAccess);},[initialAccess,place.placeId]);
  useEffect(()=>{void reload();},[reload]);
  useEffect(()=>{setParkingContext(undefined);setPointLoading(false);if(!online||!openPoint||!point?.revision)return;
    const controller=new AbortController();setPointLoading(true);void loadSharedParkingContext(point.id,controller.signal)
      .then(value=>{if(!controller.signal.aborted)setParkingContext(value);})
      .catch(cause=>{if(!controller.signal.aborted)setError(cause instanceof Error?cause.message:String(cause));})
      .finally(()=>{if(!controller.signal.aborted)setPointLoading(false);});return()=>controller.abort();},[online,openPoint,point?.id,point?.revision]);
  useEffect(()=>{if(!online)return;const controller=new AbortController();void loadMapCatalog(controller.signal).then(setCatalog).catch(()=>undefined);
    return()=>controller.abort();},[online]);
  const common=()=>({operationId:crypto.randomUUID(),observedAt:new Date().toISOString()});
  const submit=async(input:RockdevOfflineApproachOperationV11)=>{const operation=RockdevOfflineApproachOperationV11Schema.parse(input);
    setBusy(true);setError(undefined);setNotice(undefined);try{
      if(!online||relatedDrafts.length){const journalDependencies=drafts?.retained.map(item=>({batchId:item.batchId,operationId:item.operation.operationId}));
        await offline.queueAccessOperations([{...operation,...(journalDependencies?.length?{journalDependencies}:{})}]);setNotice('Approach draft saved on this device.');}
      else{setRetry(operation);await submitSharedApproachOperation(operation);setRetry(undefined);setNotice('Approach saved.');await reload();
        if(offline.unlocked)await offline.cacheWorkspace();}
      onChanged();return true;
    }catch(cause){setError(cause instanceof Error?cause.message:String(cause));throw cause;}finally{if(alive.current)setBusy(false);}};
  const saveDrawing=async(sections:ApproachSection[])=>{if(editing){const segment=editing.approach.segments.find(item=>item.segmentId===editing.segmentId)!;
      await submit({...common(),kind:'APPROACH_SEGMENT',approachId:editing.approach.approachId,segmentId:segment.segmentId,
        expectedSegmentRevision:segment.revision,selectedOwners:editing.selectedOwners,ownerContext:contexts.filter(context=>
          context.approachId===editing.approach.approachId&&editing.selectedOwners.some(owner=>ownerKey(owner)===ownerKey(context))),sections});
    }else if(newPath){
      await submit({...common(),kind:'APPROACH_CREATE',approachId:newPath.approachId,name:newPath.name,parkingId:newPath.parkingId??null,
        segments:[{segmentId:newPath.segmentId,sections}],paths:[{pathId:newPath.pathId,segmentIds:[newPath.segmentId],notes:'',characteristics:[]}],
        owners:[{sectorId:place.placeId,pathId:newPath.pathId}]});}
    setOpenDrawing(false);setEditing(undefined);setNewPath(undefined);};
  const editHistory=useCallback((history:ApproachDrawingHistory)=>{if(editing)setEditing(value=>value?{...value,history}:value);
    else setNewPath(value=>value?{...value,history}:value);},[Boolean(editing)]);
  const savePoint=async()=>{if(!point?.coordinate)throw Error('Choose a map position for the parking.');
    const fields={...common(),name:point.name,notes:point.notes,location:{type:'Point' as const,coordinates:point.coordinate},provenance:{source:'MANUAL' as const}};
    if(online&&point.revision&&parkingContext?.parkingRevision!==point.revision)throw Error('Refresh this parking before saving.');
    await submit(point.revision?{...fields,kind:'APPROACH_PARKING_UPDATE',parkingId:point.id,expectedRevision:point.revision,
      placeIds:parkings.find(parking=>parking.parkingId===point.id)!.placeIds,ownerContext:online?parkingContext!.ownerContext:contexts}:
      {...fields,kind:'APPROACH_PARKING_CREATE',parkingId:point.id,placeIds:[place.placeId]});setOpenPoint(false);setPoint(undefined);};
  const retireParking=async(id:string,revision:number)=>{const ownerContext=online?(await loadSharedParkingContext(id)).ownerContext:contexts;
    await submit({...common(),kind:'APPROACH_PARKING_RETIRE',parkingId:id,expectedRevision:revision,
      reason:'Retired unused parking from Sector approach editor',ownerContext});};
  const removeAssociation=async(item:Alternative)=>{const owners=item.approach.owners.filter(owner=>!owner.retiredAt&&ownerKey(owner)!==ownerKey(item.owner))
      .map(({sectorId,pathId})=>({sectorId,pathId}));
    if(!owners.length)return submit({...common(),kind:'APPROACH_RETIRE',approachId:item.approach.approachId,
      expectedIdentityRevision:item.approach.identityRevision,expectedMembershipRevision:item.approach.membershipRevision,
      reason:'Retired after removing its final Sector/path association',ownerContext:contexts.filter(context=>context.approachId===item.approach.approachId)});
    return submit({...common(),kind:'APPROACH_OWNERS',approachId:item.approach.approachId,expectedMembershipRevision:item.approach.membershipRevision,
      owners,newSegments:[],newPaths:[],ownerContext:contexts.filter(context=>context.approachId===item.approach.approachId&&
        context.sectorId===item.owner.sectorId&&context.pathId===item.owner.pathId)});};
  const drawingSegment=editing?.approach.segments.find(segment=>segment.segmentId===editing.segmentId),
    start=editing?(editing.approach.parkingId||editing.approach.paths.some(path=>path.segmentIds.includes(editing.segmentId)&&path.segmentIds[0]!==editing.segmentId)?drawingSegment?.sections[0]?.coordinates[0]:undefined):parkings.find(parking=>parking.parkingId===newPath?.parkingId)?.location.coordinates;
  const fixedEnd=editing&&editing.selectedOwners.some(owner=>{const path=editing.approach.paths.find(item=>item.pathId===owner.pathId)!;
    return path.segmentIds.at(-1)!==editing.segmentId;})?drawingSegment?.sections.at(-1)?.coordinates.at(-1):undefined;
  const mapCenter=point?.coordinate??(place.kind==='BOULDER'?place.location?.coordinates:place.labelPoint?.coordinates)??start??[-9,38.5] as ApproachCoordinate;
  const fileFor=(item:Alternative)=>{const parking=parkings.find(value=>value.parkingId===item.approach.parkingId);
    return exportApproachGpx(item.approach,place.placeId,item.path.pathId,parking,sectorOutline);};
  const attempt=(action:()=>Promise<unknown>)=>void action().catch(cause=>setError(cause instanceof Error?cause.message:String(cause)));
  // The owner alone decides the preferred walk (owner.preferred is Rockexplorer's shownPreferred); a sector it left
  // without one shows none. Rockdev ranks nothing itself (11-20), and an obsolete path is never preferred.
  const isPreferred=(item:Alternative)=>item.owner.preferred&&!item.path.obsolete;
  const ranked=[...visible].sort((a,b)=>Number(isPreferred(b))-Number(isPreferred(a))||(a.owner.preferenceTier??Infinity)-(b.owner.preferenceTier??Infinity)||a.path.distanceMetres-b.path.distanceMetres);
  const preferredRoutes=ranked.filter(isPreferred),otherRoutes=ranked.filter(item=>!isPreferred(item));
  const usedParkings=new Set(ranked.map(item=>item.approach.parkingId)),otherParkings=parkings.filter(parking=>!usedParkings.has(parking.parkingId));
  const parkingActions=(parking:typeof parkings[number])=>editable?[
          {key:'edit',label:t('Edit'),icon:<Pencil size={14}/>,onSelect:()=>{setPoint({id:parking.parkingId,name:parking.name,notes:parking.notes??'',coordinate:parking.location.coordinates,revision:parking.aggregateRevision});setOpenPoint(true);}},
          {key:'retire',label:t('Retire parking'),danger:true,disabled:busy,icon:<Trash2 size={14}/>,onSelect:()=>themedConfirm({title:t('Retire this parking? Active approaches must be reassigned or retired first.'),okText:t('Retire parking'),okButtonProps:{danger:true},onOk:()=>retireParking(parking.parkingId,parking.aggregateRevision)})},
          ...(online?[{key:'osm',label:t('Add to OpenStreetMap'),onSelect:()=>requestWorkspaceOpen({panel:'osm',osmPoint:{coordinate:[parking.location.coordinates[0],parking.location.coordinates[1]],preset:'PARKING',subject:{kind:'PARKING',id:parking.parkingId}}})}]:[])
        ]:[];
  const parkingInfo=(parking:typeof parkings[number])=>{const links=parkingDrivingLinks(parking.location.coordinates);return <>{parking.notes?<Typography.Paragraph>{parking.notes} <UnverifiedTag entry={fieldVerification(parking,'description')}/></Typography.Paragraph>:null}
        <details><summary>{t('Other navigation apps')}</summary><Space wrap><a href={links.google} target="_blank" rel="noopener noreferrer">{t('Google Maps')}</a><a href={links.apple} target="_blank" rel="noopener noreferrer">{t('Apple Maps')}</a></Space></details></>;};
  const parkingLine=(item:Alternative)=>{const parking=parkings.find(value=>value.parkingId===item.approach.parkingId);
    if(!parking)return <div className="approach-route-parking"><ParkingCircle size={15} aria-hidden="true"/><span>{t('No parking specified')}</span></div>;
    const first=ranked.find(other=>other.approach.parkingId===parking.parkingId)===item,actions=parkingActions(parking);
    return <div className="approach-route-parking" {...(first?{id:`access-parking-${parking.parkingId}`}:{})}><ParkingCircle size={15} aria-hidden="true"/><span>{parking.name}</span><UnverifiedTag entry={fieldVerification(parking,'name')}/>
      {onRoute?<Button size="small" icon={<Navigation size={14}/>} onClick={()=>onRoute(parking.location.coordinates)}>{t('Route to parking')}</Button>:null}
      {actions.length?<Dropdown trigger={['click']} menu={{items:actions.map(({onSelect,...action})=>({...action,onClick:onSelect}))}}><Button size="small" type="text" aria-label={t('Actions for {name}',{name:parking.name})} icon={<EllipsisVertical size={16}/>}/></Dropdown>:null}</div>;};
  const renderApproach=(item:Alternative)=>{const presented=sectorPresentedPath(item.path,place.placeId,sectorOutline,item.approach);return <AccessCard id={`access-path-${item.approach.approachId}-${item.path.pathId}`} key={associationKey(item.owner)} kind="approach" name={item.approach.name??''}
    parkingName={parkings.find(value=>value.parkingId===item.approach.parkingId)?.name}
    obsolete={item.path.obsolete} preferred={isPreferred(item)} border={approachBorder(item.path)}
    actions={[
      {key:'gpx',label:t('Export GPX'),disabled:!presented,icon:<ArrowDownToLine size={14}/>,onSelect:()=>{try{downloadApproachFile(fileFor(item));}catch(cause){setError(String(cause));}}},
      {key:'share',label:t('Share walking path'),disabled:!presented,icon:<Share2 size={14}/>,onSelect:()=>attempt(async()=>shareApproachFile(fileFor(item)))},
      ...(editable?[
        {key:'geometry',label:t('Edit geometry'),icon:<Pencil size={14}/>,onSelect:()=>{setNewPath(undefined);setEditing({approach:item.approach,segmentId:item.path.segmentIds[0]!,selectedOwners:[{sectorId:place.placeId,pathId:item.path.pathId}]});setOpenDrawing(true);}},
        {key:'details',label:t('Edit details'),onSelect:()=>setDetails({approachId:item.approach.approachId,pathId:item.path.pathId,name:item.approach.name??'',notes:item.path.notes,exposure:item.path.exposure?.rating??null,
          geometryRevision:item.path.geometryRevision,characteristicsRevision:item.path.characteristicsRevision,
          ...(item.path.characteristics.find(value=>value.key==='APPROACH_STEEPNESS')?{steepness:item.path.characteristics.find(value=>value.key==='APPROACH_STEEPNESS')!.value.stars}:{}),
          ...(item.path.characteristics.find(value=>value.key==='APPROACH_SAFETY')?{safety:item.path.characteristics.find(value=>value.key==='APPROACH_SAFETY')!.value.stars}:{})})},
        {key:'owners',label:t('Also serves other sectors…'),onSelect:()=>{setMembership(item.approach);setMembershipOpen(true);}},
        {key:'remove',label:t('Remove from Sector'),danger:true,onSelect:()=>themedConfirm({title:t('Stop using this approach for this sector? Other sectors keep it.'),okText:t('Remove from Sector'),okButtonProps:{danger:true},onOk:()=>removeAssociation(item)})},
      ]:[])
    ]}>
      {/* The owner marks this approach's name an unverified reading (core 2.6.2). */}
      <UnverifiedTag entry={fieldVerification(item.path,'name')} subject={t('Name')}/>
      {/* Its technical passages at a glance (core 2.8.1): a committing one says so on the card. */}
      <ApproachPassageBadges passages={readApproachPassages(item.path.passages)}/>
      {generatedEnd(item.path,item.approach.segments)?<Tag title={t('The last part of this approach was drawn by Rockexplorer to reach the sector border. Edit it to make it yours.')}>{t('Generated end')}</Tag>:null}
      {presented?<ApproachMetrics approach={item.approach} path={presented} catalog={mapCatalog} online={online}
        afterSummary={parkingLine(item)} details={<>{item.path.notes?<Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{item.path.notes} <UnverifiedTag entry={fieldVerification(item.path,'description')}/></Typography.Paragraph>:null}
        <ApproachPassageList passages={readApproachPassages(item.path.passages)}/>
          {(()=>{const parking=parkings.find(value=>value.parkingId===item.approach.parkingId);return parking?parkingInfo(parking):null;})()}
          {editable?<label>{t('Parking attachment (optional)')}<Select allowClear disabled={busy} style={{width:'100%'}} aria-label={t('Saved approach parking attachment')} value={item.approach.parkingId} placeholder={t('No parking attachment')}
        options={parkings.map(parking=>({value:parking.parkingId,label:parking.name}))} onChange={parkingId=>attempt(()=>submit({...common(),kind:'APPROACH_IDENTITY',approachId:item.approach.approachId,expectedIdentityRevision:item.approach.identityRevision,parkingId:parkingId??null,ownerContext:contexts.filter(context=>context.approachId===item.approach.approachId)}))}/></label>:null}
      <details className="workspace-management"><summary>{t('Technical details')}</summary><Space direction="vertical" size={2}>
        <Typography.Text type="secondary">{t('Arrival: {value1}, {value2}',{value1:presented.coordinates.at(-1)![1],value2:presented.coordinates.at(-1)![0]})}</Typography.Text>
        <Typography.Text type="secondary" copyable={{text:item.path.pathId}}>{t('Path identifier')}: {item.path.pathId}</Typography.Text>
        <Typography.Text type="secondary">{t('Shared with {count} sectors',{count:new Set(item.approach.owners.filter(owner=>!owner.retiredAt).map(owner=>owner.sectorId)).size})}</Typography.Text></Space></details></>}
        {...(editable?{onRatings:async(values:import('./ApproachMetrics.js').ApproachRatingOverrides)=>{await submit({...common(),kind:'APPROACH_PATH',approachId:item.approach.approachId,pathId:item.path.pathId,selectedSectorIds:[place.placeId],
          ownerContext:contexts.filter(c=>c.approachId===item.approach.approachId&&c.pathId===item.path.pathId&&c.sectorId===place.placeId),
          distanceRating:{expectedRevision:values.revision,expectedGeometryRevision:values.geometryRevision,value:values.distance},
          exposure:{expectedRevision:values.revision,expectedGeometryRevision:values.geometryRevision,value:values.exposure},
          characteristics:{expectedRevision:values.revision,expectedGeometryRevision:values.geometryRevision,value:[
            ...item.path.characteristics.filter(c=>c.key==='APPROACH_SAFETY').map(({key,valueSchemaVersion,value})=>({key,valueSchemaVersion,value})),
            ...(values.steepness?[{key:'APPROACH_STEEPNESS' as const,valueSchemaVersion:1 as const,value:{stars:values.steepness}}]:[])]}});}}:{})}/>:<>
        {item.path.terminal?.outcome==='STARTS_INSIDE'?null:<Alert type="info" message={t('This approach cannot be displayed from its saved sections. Refresh access or edit its geometry.')}/>}
        {parkingLine(item)}{item.path.notes?<Typography.Paragraph style={{whiteSpace:'pre-wrap'}}>{item.path.notes} <UnverifiedTag entry={fieldVerification(item.path,'description')}/></Typography.Paragraph>:null}
        <ApproachPassageList passages={readApproachPassages(item.path.passages)}/></>}
      {item.path.sectorBindings?.some(binding=>binding.sectorId===place.placeId&&binding.status==='NEEDS_REVIEW')?<Alert type="warning" message={t('This approach needs to be connected to the sector boundary. Edit its final section and choose Finish on sector boundary.')}/>:null}
      </AccessCard>;};
  return <Space direction="vertical" className="shared-approach-panel" style={{width:'100%'}}>
    {error?<Alert type="error" showIcon message={tm(error)} action={retry&&online?<Button size="small" onClick={()=>attempt(()=>submit(retry))}>{t('Retry original edit')}</Button>:undefined}/>:null}
    {notice?<Alert type="success" showIcon message={tm(notice)}/>:null}
    {drafts?.issues.length?<Alert type="warning" message={t('Some saved approach drafts need comparison')} description={drafts.issues.map(issue=>issue.message).join(' ')}/>:null}
    {!openDrawing&&!openPoint&&!membershipOpen?<><div className="paths-toolbar">
      {editable&&place.kind==='SECTOR'?<Dropdown trigger={['click']} menu={{items:[
        {key:'parking',label:t('Add parking'),icon:<ParkingCircle size={15}/>,onClick:()=>{setPoint({id:crypto.randomUUID(),name:'',notes:''});setOpenPoint(true);}},
        ...(newPath||editing?[{key:'resume',label:t('Resume approach drawing'),onClick:()=>setOpenDrawing(true)}]:[]),
        {key:'approach',label:t('Draw approach'),icon:<Pencil size={14}/>,onClick:()=>{setEditing(undefined);setNewPath(value=>value??{approachId:crypto.randomUUID(),pathId:crypto.randomUUID(),segmentId:crypto.randomUUID(),name:''});setOpenDrawing(true);}},
      ]}}><Button type="primary" icon={<Plus size={15}/>}>{t('Add')}</Button></Dropdown>:null}
      <Dropdown trigger={['click']} menu={{items:[
        {key:'refresh',label:t('Refresh access'),icon:<RefreshCw size={14}/>,disabled:!online||loading,onClick:()=>void reload()},
        {key:'all',label:t('Show all access'),disabled:!parkings.length&&!alternatives.length,onClick:()=>onShowAllAccess?.()},
        ...(editable&&place.kind==='SECTOR'?[{key:'order',label:t('Order preferences'),disabled:!alternatives.length,onClick:()=>{setTiers(Object.fromEntries(alternatives.map(item=>[associationKey(item.owner),item.owner.preferenceTier])));setRankOpen(true);}}]:[]),
      ]}}><Button aria-label={t('More path actions')} loading={loading} icon={<MoreHorizontal size={16}/>}/></Dropdown>
    </div>
    {(newPath||editing)&&!openDrawing?<Alert type="info" showIcon message={t('Unfinished approach drawing')} action={<Space><Button size="small" type="primary" onClick={()=>setOpenDrawing(true)}>{t('Resume')}</Button><Button size="small" danger onClick={()=>{setEditing(undefined);setNewPath(undefined);}}>{t('Discard')}</Button></Space>}/>:null}
    {!online&&!saved?<Alert type="info" message={t('Unlock a current saved workspace with these Sector approaches before editing offline.')}/>:null}
    <WorkflowSection title={t('Routes')}>
      {ranked.length>1&&preferredRoutes.length?<div className="approach-route-group"><Typography.Text strong className="approach-route-group__title">{t('Recommended')}</Typography.Text>{preferredRoutes.map(renderApproach)}</div>:null}
      {ranked.length>1&&otherRoutes.length?<div className="approach-route-group"><Typography.Text strong className="approach-route-group__title">{t(preferredRoutes.length?'Other routes':'Routes')}</Typography.Text>{otherRoutes.map(renderApproach)}</div>:null}
      {ranked.length===1?ranked.map(renderApproach):null}
      {!loading&&!alternatives.length&&!unmapped.approaches.length?<Typography.Text type="secondary">{t('No approaches saved for this Sector.')}</Typography.Text>:null}
      {alternatives.length&&!visible.length?<Empty description={t('No Sector path matches these characteristics.')}/>:null}
      {otherParkings.length?<details className="approach-other-parking"><summary>{t('Other parking ({count})',{count:otherParkings.length})}</summary>
        {otherParkings.map(parking=><AccessCard id={`access-parking-${parking.parkingId}`} key={parking.parkingId} name={parking.name} kind="parking" obsolete={parking.obsolete}
          {...(onRoute?{onRoute:()=>onRoute(parking.location.coordinates)}:{})} actions={parkingActions(parking)}>{parkingInfo(parking)}</AccessCard>)}</details>:null}
      {alternatives.length>1?<details><summary>{t('Filter routes')}</summary><div className="approach-filter-grid">{(['APPROACH_DISTANCE','APPROACH_STEEPNESS','APPROACH_SAFETY'] as const).map(key=><label key={key}>
        <span>{key==='APPROACH_DISTANCE'?t('Distance'):key==='APPROACH_SAFETY'?t('Safety'):t('Steepness')}</span><Select mode="multiple" style={{width:'100%'}} placeholder={t('Any')} allowClear value={pathFilters[key]??[]} options={characteristicStarOptions(key)} onChange={value=>setPathFilters(current=>({...current,[key]:value}))}/></label>)}</div></details>:null}
      <UnmappedAccessCards access={unmapped}/>
    </WorkflowSection>
    {server?.historicalRoutes?<HistoricalApproaches records={server.historicalRoutes} online={online} canEdit={canEdit}
      {...(mapCatalog?{catalog:mapCatalog}:{})} onChanged={()=>{void reload();onChanged();}}/>:null}
    </>:null}
    {membership?<ApproachOwnersEditor key={`${membership.approachId}:${membership.membershipRevision}`} open={membershipOpen} approach={membership}
      contexts={contexts} online={online} network={network} {...(saved?{workspace:saved}:{})} {...(mapCatalog?{catalog:mapCatalog}:{})}
      radius={offline.snapshot?.approachSnapRadiusMetres??server?.snapRadiusMetres??10} onRadiusSave={offline.rememberApproachSnapRadius}
      onSubmit={async operation=>{await submit(operation);setMembership(undefined);}} onClose={()=>setMembershipOpen(false)}/>:null}
    <ApproachEditorSurface open={openDrawing} title={editing?t('Edit shared approach geometry'):t('Draw an approach to this sector')} width="min(1100px, 96vw)" footer={null} onCancel={()=>setOpenDrawing(false)}>
      {editing?<><Select aria-label={t('Part of the path to edit')} value={editing.segmentId} style={{width:'100%'}} options={editing.approach.segments.filter(segment=>editing.approach.paths.some(path=>path.segmentIds.includes(segment.segmentId)))
        .map((segment,index)=>({value:segment.segmentId,label:t('Part {value1} · {value2} m',{value1:index+1,value2:Math.round(approachLength(segment.sections.flatMap(section=>section.coordinates)))})}))}
        onChange={segmentId=>setEditing(value=>value?{approach:value.approach,segmentId,selectedOwners:value.approach.owners.filter(owner=>
          value.approach.paths.find(path=>path.pathId===owner.pathId)!.segmentIds.includes(segmentId)&&owner.sectorId===place.placeId).map(({sectorId,pathId})=>({sectorId,pathId}))}:value)}/>
        <Typography.Paragraph>{t('Choose exact Sector/path associations to change. Excluded associations keep their geometry through a fork.')}</Typography.Paragraph>
        <Checkbox.Group value={editing.selectedOwners.map(ownerKey)} options={editing.approach.owners.filter(owner=>!owner.retiredAt&&
          editing.approach.paths.find(path=>path.pathId===owner.pathId)!.segmentIds.includes(editing.segmentId)).map(owner=>({value:ownerKey(owner),
            label:`${workspace?.placeHierarchy.places.find(value=>value.placeId===owner.sectorId)?.name??`Sector ${owner.sectorId.slice(0,8)}`} · ${owner.pathId.slice(0,8)}`}))}
          onChange={selected=>setEditing(value=>value?{...value,selectedOwners:value.approach.owners.filter(owner=>selected.includes(ownerKey(owner))).map(({sectorId,pathId})=>({sectorId,pathId}))}:value)}/>
      </>:newPath?<Space direction="vertical" style={{width:'100%'}}><label>{t('Approach name (optional)')}<Input value={newPath.name} placeholder={t('Automatic sector name and number')} maxLength={240} onChange={event=>setNewPath(value=>value?{...value,name:event.target.value}:value)}/></label>
        <Select allowClear aria-label={t('Parking attachment (optional)')} placeholder={t('No parking attachment')} value={newPath.parkingId??null} options={parkings.map(parking=>({value:parking.parkingId,label:parking.name}))}
          onChange={parkingId=>setNewPath(value=>{if(!value)return value;const {parkingId:_parking,...rest}=value,coordinate=parkings.find(p=>p.parkingId===parkingId)?.location.coordinates;
            return {...rest,...(parkingId?{parkingId}:{}),...(coordinate&&value.history?{history:attachApproachDrawingStart(value.history,coordinate)}:{})};})}/></Space>:null}
      {openDrawing?<ApproachDrawingEditor key={`${editing?.segmentId??newPath?.segmentId}:${newPath?.parkingId??''}`} {...(mapCatalog?{catalog:mapCatalog}:{})}
        online={online} network={network} {...(start?{start}:{})} {...(fixedEnd?{end:fixedEnd}:place.kind==='SECTOR'&&place.footprint?{sectorBoundary:{name:place.name,footprint:place.footprint}}:{})} initialSections={drawingSegment?.sections??[]}
        initialRadius={offline.snapshot?.approachSnapRadiusMetres??server?.snapRadiusMetres??saved?.access.snapRadiusMetres??10}
        {...(editing?.history??newPath?.history?{initialHistory:(editing?.history??newPath?.history)!}:{})} onHistory={editHistory}
        onRadiusSave={offline.rememberApproachSnapRadius} onSave={saveDrawing}/>:null}
      <Button danger onClick={()=>themedConfirm({title:t('Discard this approach drawing?'),okText:t('Discard drawing'),cancelText:t('Keep drawing'),onOk:()=>{setOpenDrawing(false);setEditing(undefined);setNewPath(undefined);}})}>{t('Discard drawing')}</Button>
    </ApproachEditorSurface>
    <ApproachEditorSurface open={openPoint} title={point?.revision?t('Edit parking'):t('Place parking')} width="min(900px, 96vw)" onCancel={()=>setOpenPoint(false)}
      onOk={()=>attempt(savePoint)} confirmLoading={busy} okButtonProps={{disabled:busy||!point?.coordinate||pointLoading||online&&Boolean(point?.revision)&&!parkingContext}}>
      {point?<Space direction="vertical" style={{width:'100%'}}><label>{t('Parking name (optional)')}<Input value={point.name} placeholder={t('Automatic sector name and number')} maxLength={240} onChange={event=>setPoint(value=>value?{...value,name:event.target.value}:value)}/></label>
        {parkingContext?.ownerContext.length?<Alert type="info" message={t('Moving this parking affects {value1} Sector/path associations.',{value1:parkingContext.ownerContext.length})}
          description={parkingContext.sectorNames.map(value=>value.name).join(', ')}/>:null}
        <ApproachMap editing {...(mapCatalog?{catalog:mapCatalog}:{})} online={online} center={mapCenter} readOnly={busy}
          endpoints={point.coordinate?[{id:point.id,name:point.name||'Parking',coordinate:point.coordinate}]:[]}
          {...(place.kind==='SECTOR'&&place.footprint?{footprint:place.footprint}:{})} onPick={coordinate=>setPoint(value=>value?{...value,coordinate}:value)}/>
        <label>{t('Notes')}<Input.TextArea value={point.notes} maxLength={10000} onChange={event=>setPoint(value=>value?{...value,notes:event.target.value}:value)}/></label>
      </Space>:null}
    </ApproachEditorSurface>
    <Modal open={rankOpen} title={t('Sector path preferences')} confirmLoading={busy} onCancel={()=>setRankOpen(false)} onOk={()=>attempt(async()=>{
      if(!preferenceRevision)throw Error('Refresh this Sector preference revision before saving.');await submit({...common(),kind:'APPROACH_PREFERENCES',sectorId:place.placeId,
        expectedRevision:preferenceRevision,preferences:alternatives.map(item=>({approachId:item.approach.approachId,pathId:item.path.pathId,
          tier:tiers[associationKey(item.owner)]??null}))});setRankOpen(false);})}>
      <Typography.Paragraph>{t('Lowest assigned tier is preferred. Ties are allowed. Leave every approach blank to let Rockexplorer choose the preferred one from the walk and the terrain.')}</Typography.Paragraph>
      {alternatives.map(item=><label key={associationKey(item.owner)} className="approach-preference-row">{approachDisplayName(item.approach.name,parkings.find(value=>value.parkingId===item.approach.parkingId)?.name,explorerT)} · {item.path.pathId.slice(0,8)}
        <InputNumber min={1} max={Number.MAX_SAFE_INTEGER} precision={0} value={tiers[associationKey(item.owner)]??null} placeholder={t('Unranked')}
          onChange={tier=>setTiers(current=>({...current,[associationKey(item.owner)]:tier}))}/></label>)}
    </Modal>
    <Modal className="workflow-editor" open={Boolean(details)} title={t('Approach identity and path details')} onCancel={()=>setDetails(undefined)} confirmLoading={busy} onOk={()=>attempt(async()=>{
      if(!details)return;
      if(details.exposureEdited&&!details.exposureReviewed)throw Error('Confirm that you reviewed exposure for the current complete path.');
      const approach=approaches.find(item=>item.approachId===details.approachId),path=approach?.paths.find(item=>item.pathId===details.pathId);
      if(!approach||!path)throw Error('Refresh this approach before saving details.');if(details.name!==approach.name)await submit({...common(),kind:'APPROACH_IDENTITY',
        approachId:approach.approachId,expectedIdentityRevision:approach.identityRevision,name:details.name,ownerContext:[]});
      const value=[...(details.steepness===undefined?[]:[{key:'APPROACH_STEEPNESS' as const,valueSchemaVersion:1 as const,value:{stars:details.steepness}}]),
        ...(details.safety===undefined?[]:[{key:'APPROACH_SAFETY' as const,valueSchemaVersion:1 as const,value:{stars:details.safety}}])];
      await submit({...common(),kind:'APPROACH_PATH',approachId:approach.approachId,pathId:path.pathId,selectedSectorIds:[place.placeId],
        ownerContext:contexts.filter(context=>context.approachId===approach.approachId&&context.pathId===path.pathId&&context.sectorId===place.placeId),
        notes:{expectedRevision:path.notesRevision,value:details.notes},...(details.characteristicsEdited?{characteristics:{expectedRevision:details.characteristicsRevision,
          expectedGeometryRevision:details.geometryRevision,value}}:{}),...(details.exposureReviewed?{exposure:{expectedRevision:details.characteristicsRevision,
          expectedGeometryRevision:details.geometryRevision,value:details.exposure??null}}:{})});setDetails(undefined);})}>
      {details?<Space direction="vertical" style={{width:'100%'}}><label>{t('Approach name (optional)')}<Input maxLength={240} placeholder={t('Automatic sector name and number')} value={details.name} onChange={event=>setDetails(value=>value?{...value,name:event.target.value}:value)}/></label>
        <label>{t('Sector path notes')}<Input.TextArea maxLength={10000} value={details.notes} onChange={event=>setDetails(value=>value?{...value,notes:event.target.value}:value)}/></label>
      </Space>:null}
    </Modal>
  </Space>;
}

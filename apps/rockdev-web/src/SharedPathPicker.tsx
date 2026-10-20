import {useEffect,useState} from 'react';
import {Alert,Button,Checkbox,Collapse,Select,Space,Typography} from 'antd';
import {networkSectionTraversal,splitPathSection,insertPathJunction,approachMetres,pathSectionName,type PathNetworkOwners,type PathNetworkSection,type ApproachCoordinate,type ApproachSection} from '@topomare/rockdev-contracts';
import {useLanguage} from './language.js';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {listSharedPaths,editSharedPaths,saveSharedFacts,nearbyOsmPaths,importOsmPath} from './path-network-api.js';
import {PathEvidenceForm} from './PathEvidenceForm.js';
export function SharedPathPicker({online,near,onUse,onConnect}:{online:boolean;near?:ApproachCoordinate;
 onUse:(section:ApproachSection,connect:boolean)=>void;onConnect?:(coordinate:ApproachCoordinate,nodeId:string)=>void}){
 const {t}=useLanguage(),offline=useRockdevOffline(),[paths,setPaths]=useState<PathNetworkSection[]>([]),[id,setId]=useState<string>(),[from,setFrom]=useState(0),[to,setTo]=useState(1),[reverse,setReverse]=useState(false),[error,setError]=useState<string>(),[busy,setBusy]=useState(false),[editing,setEditing]=useState(false),[limited,setLimited]=useState(false);
 const [osm,setOsm]=useState<Awaited<ReturnType<typeof nearbyOsmPaths>>>(),[wayId,setWayId]=useState<number>(),[owners,setOwners]=useState<PathNetworkOwners>({});
 const put=(path:PathNetworkSection)=>{setPaths(v=>[path,...v.filter(p=>p.metadata.segmentId!==path.metadata.segmentId)]);setId(path.metadata.segmentId);setFrom(0);setTo(path.coordinates.length-1);return path;};
 const attempt=(action:()=>Promise<unknown>)=>{setBusy(true);setError(undefined);void action().catch(e=>setError(e instanceof Error?e.message:String(e))).finally(()=>setBusy(false));};
 const reload=async()=>{const page=await listSharedPaths(near);setPaths(page.sections);setOwners(page.owners??{});setLimited(!!page.nextCursor);};
 useEffect(()=>{if(online)attempt(reload);},[online]);
 useEffect(()=>{if(online||!offline.snapshot)return;const workspace=offline.snapshot.workspace,sections:ApproachSection[]=[];
  if('trails' in workspace)for(const trail of workspace.trails.records)sections.push(...trail.sections??[]);
  if('access' in workspace&&workspace.access&&'approaches' in workspace.access)for(const approach of workspace.access.approaches)for(const segment of approach.segments)sections.push(...segment.sections);
  const saved=sections.flatMap(s=>s.mode==='FREE'&&s.path&&s.topology&&!s.traversal?[{metadata:s.path,coordinates:s.coordinates,topology:s.topology,sha256:'0'.repeat(64),actorUserId:offline.actorId!,createdAt:new Date(0).toISOString()}]:[]);
  setPaths([...new Map([...saved,...('pathNetwork' in workspace?workspace.pathNetwork??[]:[])].map(s=>[s.metadata.segmentId,s])).values()]);
 },[online,offline.snapshot]);
 const path=paths.find(p=>p.metadata.segmentId===id),pointOptions=path?.coordinates.map((coordinate,i)=>({value:i,label:`${t('Point {number}',{number:i+1})}${near?' · '+Math.round(approachMetres(near,coordinate))+' m':''}`}))??[];
 const use=(connect:boolean)=>{if(path)onUse(networkSectionTraversal(path,reverse?to:from,reverse?from:to),connect);};
 return <Collapse items={[{key:'reuse',label:t('Connect to or follow an existing path'),children:<Space direction="vertical" style={{width:'100%'}}>
  {error?<Alert type="warning" message={error}/>:null}
  <Typography.Text>{t('Choose a physical section and its entry and exit points. Saved approaches follow later edits to that shared section.')}</Typography.Text>
  {online?<Space wrap><Button loading={busy} onClick={()=>attempt(reload)}>{t('Find nearby shared paths')}</Button><Button disabled={!near||busy} onClick={()=>attempt(async()=>{if(near)setOsm(await nearbyOsmPaths(near));})}>{t('Find nearby OSM paths')}</Button></Space>:<Typography.Text>{t('Showing complete sections retained in your offline workspace.')}</Typography.Text>}
  {limited?<Typography.Text>{t('More paths are available. Place a point near the path and search again.')}</Typography.Text>:null}
  {osm?<Space direction="vertical" style={{width:'100%'}}><Select showSearch optionFilterProp="label" aria-label={t('Nearby OSM path')} placeholder={t('Choose an OSM path')} style={{width:'100%'}} value={wayId} onChange={setWayId}
   options={osm.ways.map(w=>({value:w.id,label:`${w.tags.name??w.tags.highway??t('Unnamed trail')} · OSM ${w.id}`}))}/><Button disabled={!wayId||busy} onClick={()=>attempt(async()=>{if(wayId)put(await importOsmPath(osm.origin,wayId));})}>{t('Use this OSM path')}</Button></Space>:null}
  <Select showSearch optionFilterProp="label" aria-label={t('Shared trail section')} placeholder={t('Choose a shared path')} style={{width:'100%'}} value={id} onChange={value=>{const p=paths.find(s=>s.metadata.segmentId===value)!;setId(value);setFrom(0);setTo(p.coordinates.length-1);setEditing(false);}}
   options={paths.map(p=>({value:p.metadata.segmentId,label:`${pathSectionName(p.metadata,owners[p.metadata.segmentId])??t('Unnamed trail')} · ${p.topology.osm?'OSM':'RockDev'} · ${p.metadata.segmentId.slice(0,8)}`}))}/>
  {path?<><label>{t('Entry point')}<Select style={{width:'100%'}} aria-label={t('Entry point')} value={from} options={pointOptions} onChange={setFrom}/></label>
   <label>{t('Exit point')}<Select style={{width:'100%'}} aria-label={t('Exit point')} value={to} options={pointOptions} onChange={setTo}/></label>
   <Checkbox checked={reverse} onChange={e=>setReverse(e.target.checked)}>{t('Reverse direction')}</Checkbox>
   <Space wrap><Button disabled={from===to} onClick={()=>use(false)}>{t('Continue along selected section')}</Button>
    {onConnect?<Button onClick={()=>onConnect(path.coordinates[from]!,path.topology.nodeIds[from]!)}>{t('Join drawing to entry point')}</Button>:null}</Space>
   {onConnect&&near&&online?<Button disabled={busy} onClick={()=>attempt(async()=>{const inserted=insertPathJunction(path,near,crypto.randomUUID());let next=inserted.section;
     if(inserted.changed)next=(await editSharedPaths({mutationId:crypto.randomUUID(),observedAt:new Date().toISOString(),replacements:[],upserts:[{expectedRevision:path.metadata.revision,metadata:next.metadata,coordinates:next.coordinates,topology:next.topology}]})).sections[0]!;
     put(next);setFrom(inserted.vertex);onConnect(next.coordinates[inserted.vertex]!,next.topology.nodeIds[inserted.vertex]!);
   })}>{t('Join drawing at the nearest point on this path')}</Button>:null}
   <Button disabled={from===to} onClick={()=>use(true)}>{t('Add an explicit off-path connector and continue')}</Button>
   {online?<><Button onClick={()=>setEditing(!editing)}>{t('Edit shared section facts or split')}</Button>
    {editing?<><Alert type="info" message={t('Saving a shared section updates all trails and approaches that use it.')}/>
     <PathEvidenceForm value={path.metadata} onChange={metadata=>setPaths(v=>v.map(p=>p.metadata.segmentId===id?{...p,metadata}:p))}/>
     <Space wrap><Button type="primary" disabled={busy} onClick={()=>attempt(async()=>put(await saveSharedFacts(path)))}>{t('Save shared section facts')}</Button>
      <Button disabled={busy||from===0||from===path.coordinates.length-1} onClick={()=>attempt(async()=>{const result=await editSharedPaths(splitPathSection(path,from,crypto.randomUUID()));setPaths(v=>[...result.sections,...v.filter(p=>p.metadata.segmentId!==id)]);setId(undefined);setEditing(false);})}>{t('Split at entry point')}</Button></Space></>:null}</>:null}
  </>:null}
 </Space>}]} />;
}

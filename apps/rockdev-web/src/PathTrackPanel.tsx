import {useContext,useEffect,useRef,useState} from 'react';
import {Alert,Button,Checkbox,Collapse,InputNumber,Select,Space,Typography} from 'antd';
import type {ApproachSection,PathTrack} from '@topomare/rockdev-contracts';
import {useRockdevOffline} from './RockdevOfflineContext.js';
import {PathAuthoringContext} from './path-authoring-context.js';
import {appendTrackFix,importGpx,newPathTrack,trackSection} from './path-tracks.js';
import {useLanguage} from './language.js';
export function PathTrackPanel({onUse}:{onUse:(section:ApproachSection)=>void}){
 const {t}=useLanguage(),offline=useRockdevOffline(),{location}=useContext(PathAuthoringContext);
 const [tracks,setTracks]=useState<PathTrack[]>([]),[track,setTrack]=useState<PathTrack>(),[error,setError]=useState<string>(),[own,setOwn]=useState(false),[segment,setSegment]=useState(0),[first,setFirst]=useState(0),[last,setLast]=useState(1);
 const current=useRef(track);current.current=track;const writes=useRef(Promise.resolve()),callbacks=useRef(offline);callbacks.current=offline;
 const retain=(value:PathTrack)=>{current.current=value;setTrack(value);writes.current=writes.current.then(()=>callbacks.current.savePathTrack(value)).catch(e=>setError(e instanceof Error?e.message:String(e)));};
 useEffect(()=>{if(offline.unlocked)void offline.readPathTracks().then(values=>{setTracks(values);setTrack(v=>v??values.find(v=>v.status!=='FINISHED')??values[0]);}).catch(e=>setError(String(e)));},[offline.unlocked,offline.readPathTracks]);
 const recording=track?.status==='RECORDING';
 useEffect(()=>{
  if(!recording||!location)return;
  const owner=location.acquire(true),unsubscribe=location.subscribe(()=>{
   const value=current.current,s=location.getSnapshot();if(!value||value.status!=='RECORDING')return;
   if(s.status==='READY'&&s.fix)try{const next=appendTrackFix(value,s.fix);if(next!==value)retain(next);}catch(e){setError(String(e));retain({...value,status:'PAUSED'});}
   else if(['DENIED','UNAVAILABLE'].includes(s.status)){retain({...value,status:'PAUSED'});setError('GPS recording stopped. Resume to begin a new continuous segment.');}
  });
  const hidden=()=>{if(document.hidden&&current.current){retain({...current.current,status:'PAUSED'});setError('Recording paused while the page was hidden. Resume after returning.');}};
  document.addEventListener('visibilitychange',hidden);
  return()=>{owner.release();unsubscribe();document.removeEventListener('visibilitychange',hidden);const value=current.current;if(value?.status==='RECORDING'){const paused:PathTrack={...value,status:'PAUSED'};current.current=paused;writes.current=writes.current.then(()=>callbacks.current.savePathTrack(paused)).catch(()=>undefined);}};
 },[recording,location]);
 const fixes=track?.segments[segment]?.fixes??[];
 return <Collapse items={[{key:'tracks',label:t('GPS recording and GPX'),children:<Space direction="vertical" style={{width:'100%'}}>
  <Typography.Text>{t('Keep this page visible while recording. Pauses and GPS gaps remain separate; raw tracks stay private on this device.')}</Typography.Text>
  {!offline.unlocked?<Alert type="info" message={t('Unlock Offline & Sync before recording or importing a track.')}/>:null}
  {error?<Alert type="warning" message={error}/>:null}
  <Space wrap><Button disabled={!offline.unlocked||!location||recording} onClick={()=>retain(newPathTrack('GPS',{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:new Date().toISOString()}))}>{t('Start recording')}</Button>
   <Button disabled={!recording} onClick={()=>track&&retain({...track,status:'PAUSED'})}>{t('Pause')}</Button>
   <Button disabled={!offline.unlocked||track?.status!=='PAUSED'} onClick={()=>track&&retain({...track,status:'RECORDING',segments:[...track.segments,{reason:'RESUME',fixes:[]}]})}>{t('Resume')}</Button>
   <Button disabled={!track||track.status==='FINISHED'} onClick={()=>track&&retain({...track,status:'FINISHED'})}>{t('Finish recording')}</Button></Space>
  <Checkbox checked={own} onChange={e=>setOwn(e.target.checked)}>{t('I recorded the imported track with GPS and may contribute its geometry.')}</Checkbox>
  <label>{t('Import GPX')}<input aria-label={t('Import GPX')} type="file" accept=".gpx,application/gpx+xml" disabled={!offline.unlocked||recording}
    onChange={e=>{const file=e.target.files?.[0];if(file)void importGpx(file,own).then(value=>{retain(value);setTracks(v=>[value,...v]);setSegment(0);setFirst(0);setLast(value.segments[0]!.fixes.length-1);}).catch(e=>setError(String(e)));e.target.value='';}}/></label>
  {tracks.length?<Select aria-label={t('Saved GPS track')} value={track?.trackId} disabled={recording} style={{width:'100%'}} options={tracks.map(v=>({value:v.trackId,label:`${v.origin} · ${v.createdAt}`}))}
    onChange={id=>{setTrack(tracks.find(v=>v.trackId===id));setSegment(0);setFirst(0);setLast(1);}}/>:null}
  {track?<><Typography.Text role="status">{track.status} · {track.segments.reduce((n,s)=>n+s.fixes.length,0)} {t('recorded points')}</Typography.Text>
   <Select aria-label={t('Continuous track segment')} value={segment} options={track.segments.map((s,i)=>({value:i,label:`${i+1} · ${s.fixes.length} ${t('points')} · ${s.reason}`}))}
    onChange={i=>{setSegment(i);setFirst(0);setLast(track.segments[i]!.fixes.length-1);}}/>
   <Space><label>{t('First point')}<InputNumber min={0} max={Math.max(0,fixes.length-2)} value={first} onChange={v=>v!==null&&setFirst(v)}/></label>
    <label>{t('Last point')}<InputNumber min={first+1} max={Math.max(1,fixes.length-1)} value={last} onChange={v=>v!==null&&setLast(v)}/></label></Space>
   {fixes.some(f=>f.accuracyMetres!==null&&f.accuracyMetres>20)?<Typography.Text>{t('This segment contains fixes with accuracy worse than 20 m. Inspect it before using its geometry.')}</Typography.Text>:null}
   <Button disabled={recording||fixes.length<2} onClick={()=>{try{onUse(trackSection(track,segment,first,last,offline.actorId));}catch(e){setError(String(e));}}}>{t('Use selected recorded section')}</Button></>:null}
 </Space>}]} />;
}

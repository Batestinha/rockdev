import {useEffect,useState} from 'react';
import {Button,Select,Checkbox} from 'antd';
import {X} from 'lucide-react';
import type {GeographicSearchEntry} from '@topomare/rockdev-contracts';
import type {useNavigation} from './use-navigation.js';
import {useLanguage} from './language.js';
export function NavigationPanel({navigation,searchSelection,open:requestedOpen,onOpenChange}:{navigation:ReturnType<typeof useNavigation>;searchSelection?:GeographicSearchEntry|undefined;
  /** Controlled by the map toolbar's Route tool when provided. */open?:boolean;onOpenChange?:(open:boolean)=>void}){
  const {t,language}=useLanguage(),[voice,setVoice]=useState(false),[error,setError]=useState<string>();
  const {state,controller,origin,destination,mode,setMode}=navigation;
  const guiding=state.phase==='NAVIGATING',tracking=state.locationStatus==='TRACKING',[openState,setOpenState]=useState(false);
  const open=requestedOpen??openState,setOpen=(value:boolean)=>{setOpenState(value);if(value!==open)onOpenChange?.(value);};
  useEffect(()=>{if(origin||destination)setOpen(true);},[origin,destination]);
  // The map toolbar's Route tool is the only way in; the panel has no second toggle of its own.
  if(!open)return null;
  return <section className="rockdev-navigation-panel" aria-label={t('Route')}>
    <div className="navigation-panel-heading"><strong>{t('Route')}</strong>
      <Button type="text" size="small" icon={<X size={16}/>} aria-label={t('Close route')} onClick={()=>setOpen(false)}/></div>
    <div className="navigation-panel-content">
    <small>{t('Keep Rockdev visible during guidance.')}</small>
    {!guiding&&state.phase!=='ARRIVED'?<>
      <p>{t('Choose a start and destination from the map menu, or use your location and a search result.')}</p>
      <div>{t('Start')}: {origin?`${origin[1].toFixed(5)}, ${origin[0].toFixed(5)}`:t('Not selected')}</div>
      <div>{t('Destination')}: {destination?`${destination[1].toFixed(5)}, ${destination[0].toFixed(5)}`:t('Not selected')}</div>
      <Button size="small" onClick={()=>navigator.geolocation.getCurrentPosition(position=>{navigation.setOrigin([position.coords.longitude,position.coords.latitude]);setError(undefined);},()=>setError(t('Location is unavailable')),{enableHighAccuracy:true,maximumAge:0,timeout:20_000})}>{t('Start from my location')}</Button>
      {searchSelection?<Button size="small" onClick={()=>navigation.setDestination(searchSelection.location.coordinates)}>{t('Route to search result')}</Button>:null}
      <Select aria-label={t('Travel mode')} value={mode} onChange={value=>{controller.stop();setMode(value);}}
        options={[{value:'walking',label:t('Walking')},{value:'cycling',label:t('Cycling')},{value:'car',label:t('Car')}]}/>
      <Button disabled={!origin||!destination||state.pending} loading={state.pending} onClick={()=>void controller.preview({origin:origin!,destination:destination!,mode,language:language==='pt'?'pt-PT':'en-US'})}>{t('Calculate route')}</Button>
      {state.phase==='PREVIEW'?<><Checkbox checked={voice} onChange={event=>setVoice(event.target.checked)}>{t('Spoken instructions')}</Checkbox>
        <Button type="primary" onClick={()=>controller.start(voice)}>{t('Start navigation')}</Button></>:null}
    </>:<>
      <p role="status">{state.phase==='ARRIVED'?t('You have arrived'):tracking?state.instruction:
        state.locationStatus==='APPROXIMATE'?t('Showing your approximate location'):t('Waiting for a fresh location')}</p>
      {guiding&&state.horizontalAccuracy!==undefined?<p>{t('Location accuracy: about {metres} m',{metres:Math.ceil(state.horizontalAccuracy)})}</p>:null}
      {guiding&&state.locationStatus==='APPROXIMATE'?<p>{t('Enable precise location for this browser and move to open sky for turn-by-turn guidance.')}</p>:null}
      {state.progress&&(!guiding||tracking)?<p>{Math.round(state.progress.distanceToNextManeuver)} m · {(state.progress.distanceRemaining/1000).toFixed(1)} km · {Math.ceil(state.progress.durationRemaining/60)} min</p>:null}
      {guiding?<Button disabled={!state.position} onClick={()=>controller.follow(true)}>{t('Recenter')}</Button>:null}
    </>}
    {state.route&&state.phase==='PREVIEW'?<p>{(state.route.distance/1000).toFixed(1)} km · {Math.ceil(state.route.steps.reduce((n,step)=>n+step.duration,0)/60)} min</p>:null}
    {state.phase!=='IDLE'||state.pending?<Button onClick={()=>controller.stop()}>{t('Stop navigation')}</Button>:null}
    {state.pending&&guiding?<p role="status">{t('Recalculating route…')}</p>:null}
    {state.voiceAvailable===false?<p>{t('A voice for this language is unavailable. Follow the on-screen instructions.')}</p>:null}
    {state.error||error?<p role="alert">{t(state.error??error!)}</p>:null}
    </div>
  </section>;
}

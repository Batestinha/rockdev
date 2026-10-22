import {useCallback,useEffect,useRef,useState} from 'react';
import {Button} from 'antd';
import {useLanguage} from './language.js';
/** Candidates lead: reviewing places to check is the common task; coverage and scanner details follow. */
export const discoveryViews=['candidates','sources','scans','activity','overview'] as const;
export type DiscoveryView=typeof discoveryViews[number];
const labels:Record<DiscoveryView,string>={overview:'Coverage',candidates:'Opportunities',sources:'Sources',scans:'Scans',activity:'Activity'};
export function readScanRequest(url:URL){const value=url.searchParams.get('scanRequest');return value&&/^[a-f0-9]{8}-[a-f0-9]{4}-[1-8][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/iu.test(value)?value.toLowerCase():undefined;}
export function readDiscoveryView(url:URL):DiscoveryView{
  if((url.searchParams.has('scanningStage')||url.searchParams.has('manualRequest'))&&!url.searchParams.has('discoveryView'))return 'activity';
  if(readScanRequest(url)&&!url.searchParams.has('discoveryView'))return 'scans';
  return discoveryViews.find(view=>view===url.searchParams.get('discoveryView'))??'candidates';
}
export function useDiscoveryNavigation(){
  const [view,setView]=useState(()=>readDiscoveryView(new URL(window.location.href)));
  const current=useRef(view),positions=useRef(new Map<DiscoveryView,number>());current.current=view;
  const navigate=useCallback((next:DiscoveryView,push=true)=>{
    const rail=document.getElementById('workspace-context');positions.current.set(current.current,rail?.scrollTop??0);
    current.current=next;setView(next);
    if(push){const url=new URL(window.location.href);url.searchParams.set('discoveryView',next);
      const {discoveryPanel:_panel,...state}=window.history.state??{};window.history.pushState(state,'',url);}
    requestAnimationFrame(()=>{
      if(rail)rail.scrollTop=positions.current.get(next)??0;
      document.querySelector<HTMLButtonElement>(`[data-discovery-view="${next}"]`)?.focus({preventScroll:true});
    });
  },[]);
  useEffect(()=>{const pop=()=>navigate(readDiscoveryView(new URL(window.location.href)),false);
    window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);},[navigate]);
  return {view,navigate};
}

/** Browser history changes the editor step, never its unsaved values. */
export function useScanEditorNavigation(active:boolean){
  const [step,setValue]=useState<'CLOSED'|'AREA'|'REVIEW'>('CLOSED');
  const current=useRef(step),origin=useRef<HTMLElement|null>(null),generation=useRef(crypto.randomUUID());current.current=step;
  const setStep=useCallback((next:'CLOSED'|'AREA'|'REVIEW')=>{
    if(current.current===next)return;
    if(current.current==='CLOSED')origin.current=document.activeElement instanceof HTMLElement?document.activeElement:null;
    current.current=next;setValue(next);
    if(next==='CLOSED')generation.current=crypto.randomUUID();
    const state={...window.history.state,scanEditor:{generation:generation.current,step:next}};
    if(next==='CLOSED')window.history.replaceState(state,'');else window.history.pushState(state,'');
    requestAnimationFrame(()=>{
      if(next==='CLOSED')origin.current?.focus({preventScroll:true});
      else document.querySelector<HTMLElement>('.manual-selection-editor h4')?.focus({preventScroll:true});
    });
  },[]);
  useEffect(()=>{
    const pop=()=>{if(!active)return;const entry=window.history.state?.scanEditor;
      // Leaving review returns to the area step with every edit intact. Leaving
      // the editor keeps it suspended; only Discard or successful Save clears it.
      if(entry?.generation===generation.current&&(entry.step==='AREA'||entry.step==='REVIEW')){
        current.current=entry.step;setValue(entry.step);
        requestAnimationFrame(()=>document.querySelector<HTMLElement>('.manual-selection-editor h4')?.focus({preventScroll:true}));
      }
    };
    window.addEventListener('popstate',pop);return()=>window.removeEventListener('popstate',pop);
  },[active]);
  return [step,setStep] as const;
}
export function DiscoveryNavigation({view,onView}:{view:DiscoveryView;onView:(value:DiscoveryView)=>void}){
  const {t}=useLanguage(),scanning=['scans','activity','overview'].includes(view);
  return <><nav className="discovery-navigation" aria-label={t('Discovery tasks')}>
    {(['candidates','sources','scans'] as const).map(item=><Button key={item} data-discovery-view={item}
      aria-current={(item==='scans'?scanning:view===item)?'page':undefined}
      type={(item==='scans'?scanning:view===item)?'primary':'default'} onClick={()=>onView(item)}>{t(item==='scans'?'LiDAR scanning':labels[item])}</Button>)}
  </nav>{scanning?<nav className="discovery-navigation" aria-label={t('LiDAR scanning tasks')}>
    {(['scans','activity','overview'] as const).map(item=><Button key={item} data-discovery-view={item} aria-current={view===item?'page':undefined}
      type={view===item?'primary':'default'} onClick={()=>onView(item)}>{t(labels[item])}</Button>)}
  </nav>:null}</>;
}

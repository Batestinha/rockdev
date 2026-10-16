import {useLanguage} from './language.js';
import {useEffect,useState,useRef,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Button,Typography} from 'antd';
import {X} from 'lucide-react';

/** Keep editor identity independent of the number of visible child places.
 * Space flattens fragments and keys unkeyed children by the flattened index. */
export function PlaceDetailContent({children}:{children:ReactNode}){
  return <div className="site-detail-stack" style={{display:'flex',flexDirection:'column',gap:16}}>{children}</div>;
}

/** One contextual surface alongside the persistent map; a bottom sheet on phones. */
export function WorkspacePanel({open,title,summary,onClose,onBack,compact=false,className='',historyKey,children}:{
  open:boolean;title:ReactNode;summary?:ReactNode;onClose:()=>void;onBack?:()=>void;compact?:boolean;className?:string;historyKey?:string;children:ReactNode;
}) {
  const {t}=useLanguage();
  const [target,setTarget]=useState<HTMLElement|null>(null);
  useEffect(()=>setTarget(document.getElementById('workspace-context')),[]);
  const panel=useRef<HTMLElement>(null);
  const closeRef=useRef(onClose);closeRef.current=onClose;
  useEffect(()=>{
    if(!open||!historyKey)return;
    window.history.pushState({...window.history.state,discoveryPanel:historyKey},'');
    const pop=()=>{if(window.history.state?.discoveryPanel!==historyKey)closeRef.current();};
    window.addEventListener('popstate',pop);
    return()=>{window.removeEventListener('popstate',pop);
      if(window.history.state?.discoveryPanel===historyKey){const {discoveryPanel:_panel,...rest}=window.history.state;window.history.replaceState(rest,'');}};
  },[open,historyKey]);
  const close=()=>{if(historyKey&&window.history.state?.discoveryPanel===historyKey)window.history.back();else onClose();};
  useEffect(()=>{
    if(!open||!target)return;
    const origin=document.activeElement instanceof HTMLElement?document.activeElement:null,scroll=target.scrollTop;
    target.scrollTop=0;
    const frame=requestAnimationFrame(()=>panel.current?.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true}));
    return()=>{cancelAnimationFrame(frame);target.scrollTop=scroll;if(origin?.isConnected)origin.focus({preventScroll:true});};
  },[open,target]);
  return target?createPortal(<section ref={panel} className={`workspace-detail-panel ${className}${compact?' workspace-detail-panel--compact':''}`} hidden={!open}
    aria-label={typeof title==='string' ? title : t("Workspace details")}>
    <div className="workspace-panel-heading">
      <div className="workspace-panel-title"><Typography.Title level={4}>{title}</Typography.Title>{compact&&summary?summary:null}</div>
      <div className="workspace-panel-heading-actions">
        <Button onClick={historyKey?close:onBack??onClose}>{t("Back")}</Button>
        <Button type="text" icon={<X size={20}/>} aria-label={t("Close selection")} title={t("Close selection")} onClick={close}/>
      </div>
    </div>
    <div className="workspace-detail-content">{children}</div>
  </section>,target):null;
}

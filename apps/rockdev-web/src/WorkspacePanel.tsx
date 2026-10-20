import {useLanguage} from './language.js';
import {createContext,useContext,useEffect,useState,useRef,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Button,Typography} from 'antd';
import {X,Maximize2,Minimize2} from 'lucide-react';

/** Keep editor identity independent of the number of visible child places.
 * Space flattens fragments and keys unkeyed children by the flattened index. */
export function PlaceDetailContent({children}:{children:ReactNode}){
  return <div className="site-detail-stack" style={{display:'flex',flexDirection:'column',gap:16}}>{children}</div>;
}

/** Back for every panel when something sits beneath it in the panel stack; a panel's own Back takes precedence. */
export const PanelBackContext=createContext<{label:string;onBack:()=>void}|undefined>(undefined);

/** One contextual surface alongside the persistent map; a bottom sheet on phones. */
export function WorkspacePanel({open,title,summary,onClose,onBack,backLabel,compact=false,className='',children}:{
  open:boolean;title:ReactNode;summary?:ReactNode;onClose:()=>void;onBack?:()=>void;backLabel?:string;compact?:boolean;className?:string;children:ReactNode;
}) {
  const {t}=useLanguage();
  const [expanded,setExpanded]=useState(false);
  const [target,setTarget]=useState<HTMLElement|null>(null);
  useEffect(()=>setTarget(document.getElementById('workspace-context')),[]);
  const panel=useRef<HTMLElement>(null);
  const stacked=useContext(PanelBackContext);
  const back=onBack??stacked?.onBack,label=backLabel??(onBack?undefined:stacked?.label);
  useEffect(()=>{
    if(!open||!target)return;
    const origin=document.activeElement instanceof HTMLElement?document.activeElement:null,scroll=target.scrollTop;
    target.scrollTop=0;
    const frame=requestAnimationFrame(()=>panel.current?.querySelector<HTMLButtonElement>('button')?.focus({preventScroll:true}));
    return()=>{cancelAnimationFrame(frame);target.scrollTop=scroll;if(origin?.isConnected)origin.focus({preventScroll:true});};
  },[open,target]);
  return target?createPortal(<section ref={panel} className={`workspace-detail-panel ${className}${compact?' workspace-detail-panel--compact':''}`} hidden={!open} data-expanded={expanded}
    aria-label={typeof title==='string' ? title : t("Workspace details")}>
    <div className="workspace-panel-heading">
      <div className="workspace-panel-title"><Typography.Title level={4}>{title}</Typography.Title>{compact&&summary?summary:null}</div>
      <div className="workspace-panel-heading-actions">
        {/* Back only when it leads somewhere other than Close does. */}
        {back?<Button className="workspace-panel-back" title={label??t("Back")} onClick={back}><span>{label??t("Back")}</span></Button>:null}
        <Button className="workspace-panel-expand" type="text" icon={expanded?<Minimize2 size={18}/>:<Maximize2 size={18}/>}
          aria-label={t(expanded?'Reduce workspace':'Expand workspace')} aria-pressed={expanded} onClick={()=>setExpanded(value=>!value)}/>
        <Button type="text" icon={<X size={20}/>} aria-label={t("Close selection")} title={t("Close selection")} onClick={onClose}/>
      </div>
    </div>
    <div className="workspace-detail-content">{children}</div>
  </section>,target):null;
}

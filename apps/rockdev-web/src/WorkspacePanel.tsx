import {useLanguage} from './language.js';
import {useEffect,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Button,Typography} from 'antd';
import {X} from 'lucide-react';

/** One contextual surface alongside the persistent map; a bottom sheet on phones. */
export function WorkspacePanel({open,title,summary,onClose,onBack,compact=false,className='',children}:{
  open:boolean;title:ReactNode;summary?:ReactNode;onClose:()=>void;onBack?:()=>void;compact?:boolean;className?:string;children:ReactNode;
}) {
  const {t}=useLanguage();
  const [target,setTarget]=useState<HTMLElement|null>(null);
  useEffect(()=>setTarget(document.getElementById('workspace-context')),[]);
  useEffect(()=>{if(open&&target)target.scrollTop=0;},[open,target]);
  return target?createPortal(<section className={`workspace-detail-panel ${className}${compact?' workspace-detail-panel--compact':''}`} hidden={!open}
    aria-label={typeof title==='string' ? title : t("Workspace details")}>
    <div className="workspace-panel-heading">
      <div className="workspace-panel-title"><Typography.Title level={4}>{title}</Typography.Title>{compact&&summary?summary:null}</div>
      <div className="workspace-panel-heading-actions">
        <Button onClick={onBack??onClose}>{t("Back")}</Button>
        <Button type="text" icon={<X size={20}/>} aria-label={t("Close selection")} title={t("Close selection")} onClick={onClose}/>
      </div>
    </div>
    <div className="workspace-detail-content">{children}</div>
  </section>,target):null;
}

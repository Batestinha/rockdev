import {useLanguage} from './language.js';
import {useEffect,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Button,Typography} from 'antd';
import {Maximize2,X} from 'lucide-react';

/** One contextual surface alongside the persistent map; a bottom sheet on phones. */
export function WorkspacePanel({open,title,onClose,onBack,onExpand,compact=false,children}:{
  open:boolean;title:ReactNode;onClose:()=>void;onBack?:()=>void;onExpand?:()=>void;compact?:boolean;children:ReactNode;
}) {
  const {t}=useLanguage();
  const [target,setTarget]=useState<HTMLElement|null>(null);
  useEffect(()=>setTarget(document.getElementById('workspace-context')),[]);
  useEffect(()=>{if(open&&target)target.scrollTop=0;},[open,target]);
  return target?createPortal(<section className={`workspace-detail-panel${compact?' workspace-detail-panel--compact':''}`} hidden={!open}
    aria-label={typeof title==='string' ? title : t("Workspace details")}>
    <div className="workspace-panel-heading">
      <Typography.Title level={4}>{title}</Typography.Title>
      <div className="workspace-panel-heading-actions">
        {compact&&onExpand?<Button type="primary" icon={<Maximize2 size={17}/>} onClick={onExpand}>{t("Details")}</Button>:null}
        {compact?<Button type="text" icon={<X size={20}/>} aria-label={t("Close selection")} onClick={onClose}/>
          :<Button onClick={onBack??onClose}>{t("Back")}</Button>}
      </div>
    </div>
    <div className="workspace-detail-content">{children}</div>
  </section>,target):null;
}

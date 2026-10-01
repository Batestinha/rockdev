import {useLanguage} from './language.js';
import {useEffect,useState,type ReactNode} from 'react';
import {createPortal} from 'react-dom';
import {Button,Typography} from 'antd';

/** One contextual surface alongside the persistent map; a bottom sheet on phones. */
export function WorkspacePanel({open,title,onClose,children}:{open:boolean;title:ReactNode;onClose:()=>void;children:ReactNode}) {
  const {t}=useLanguage();
  const [target,setTarget]=useState<HTMLElement|null>(null);
  useEffect(()=>setTarget(document.getElementById('workspace-context')),[]);
  useEffect(()=>{if(open&&target)target.scrollTop=0;},[open,target]);
  return target?createPortal(<section className="workspace-detail-panel" hidden={!open} aria-label={typeof title==='string' ? title : t("Workspace details")}>
    <div className="workspace-panel-heading"><Typography.Title level={4}>{title}</Typography.Title><Button onClick={onClose}>{t("Back")}</Button></div>
    {children}</section>,target):null;
}

import { Button } from "@topomare/ui";

import {BookOpen,ClipboardList,Download,Layers3,Map as MapIcon,Route,ScanSearch,X} from 'lucide-react';
import {useEffect,useRef,type ReactNode} from 'react';
import {useLanguage} from './language.js';

/** Tools opened over the map. Home ('explore') is place browsing: closing any tool returns there, so it has no menu item.
    Administration and preferences live in the account area; Add is an action, not a destination. */
export type TaskDestination='explore'|'work'|'paths'|'osm'|'discovery'|'offline'|'administration'|'preferences'|'imports';
type Props={destination:TaskDestination;pendingCount:number;draftCount:number;
  canViewImports?:boolean;onDestination:(destination:TaskDestination)=>void;add?:ReactNode;
  /** The destinations live in a left drawer, opened from the top bar's menu button on desktop and the app bar's on phones. */menuOpen:boolean;onMenu:(open:boolean)=>void};

/** One drawer serves both layouts, so phones and desktop expose the same destinations and actions. */
export function WorkspaceNavigation({destination,pendingCount,draftCount,onDestination,add,menuOpen,onMenu,canViewImports}:Props){
  const {t}=useLanguage();
  const drawer=useRef<HTMLElement>(null);
  // Focus moves into the drawer when it opens and back to the control that opened it when it closes.
  useEffect(()=>{
    if(!menuOpen)return;
    const opener=document.activeElement instanceof HTMLElement?document.activeElement:null;
    const frame=requestAnimationFrame(()=>drawer.current?.querySelector<HTMLElement>('[aria-current="page"],[data-destination]')?.focus({preventScroll:true}));
    return()=>{cancelAnimationFrame(frame);if(opener?.isConnected&&drawer.current?.contains(document.activeElement))opener.focus({preventScroll:true});};
  },[menuOpen]);
  const count=(value:number)=>value>0?<span className="workspace-queue-count" aria-hidden="true">{value}</span>:null;
  const tasks=[
    {key:'work' as const,label:t('My work'),icon:<ClipboardList size={20} aria-hidden="true"/>,badge:count(draftCount),
      ...(draftCount?{description:t('{count} drafts',{count:draftCount})}:{})},
    ...(canViewImports?[{key:'imports' as const,label:t('Sources & imports'),icon:<BookOpen size={20} aria-hidden="true"/>,badge:null}]:[]),
    {key:'paths' as const,label:t('Paths'),icon:<Route size={20} aria-hidden="true"/>,badge:null},
    {key:'osm' as const,label:t('OpenStreetMap'),icon:<MapIcon size={20} aria-hidden="true"/>,badge:null},
    {key:'discovery' as const,label:t('Discovery'),icon:<ScanSearch size={20} aria-hidden="true"/>,badge:null},
    {key:'offline' as const,label:t('Offline'),icon:<Download size={20} aria-hidden="true"/>,badge:count(pendingCount),
      ...(pendingCount?{description:t('{count} changes waiting to sync',{count:pendingCount})}:{})},
  ];
  return <>
    {menuOpen?<div className="workspace-menu-backdrop" aria-hidden="true" onClick={()=>onMenu(false)}/>:null}
    <nav ref={drawer} id="workspace-menu" className="workspace-task-rail workspace-panel-launcher" aria-label={t('Workspaces')} data-open={menuOpen}
      onKeyDown={event=>{if(event.key==='Escape')onMenu(false);}}>
      <span className="workspace-rail-caption"><Layers3 size={16} aria-hidden="true"/>{t('Workspace')}
        <Button variant="text" size="small" className="workspace-menu-close" icon={<X size={16}/>} aria-label={t('Close menu')} onClick={()=>onMenu(false)} /></span>
      {add?<div className="workspace-rail-add">{add}</div>:null}
      {tasks.map(task=><Button key={task.key} variant="text" icon={task.icon} {...('description' in task?{'aria-description':task.description,title:task.description}:{})} data-destination={task.key} aria-current={destination===task.key?'page':undefined} onClick={()=>{onMenu(false);onDestination(task.key);}}>
        <span>{task.label}</span>{task.badge}
      </Button>)}
    </nav>
  </>;
}

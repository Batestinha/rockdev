import {Button} from 'antd';
import {ClipboardList,Compass,Download,Layers3,Map as MapIcon,Route,ScanSearch,X} from 'lucide-react';
import type {ReactNode} from 'react';
import {useLanguage} from './language.js';

/** Primary destinations. Administration and preferences live in the account area; Add is an action, not a destination. */
export type TaskDestination='explore'|'work'|'paths'|'osm'|'discovery'|'offline'|'administration'|'preferences';
type Props={destination:TaskDestination;pendingCount:number;draftCount:number;
  onDestination:(destination:TaskDestination)=>void;add?:ReactNode;
  /** Desktop: the destinations live in a left drawer opened from the top bar's menu button. */menuOpen:boolean;onMenu:(open:boolean)=>void};

/** Both layouts expose the same six destinations and invoke the same navigation actions. */
export function WorkspaceNavigation({destination,pendingCount,draftCount,onDestination,add,menuOpen,onMenu}:Props){
  const {t}=useLanguage();
  const count=(value:number)=>value>0?<span className="workspace-queue-count" aria-hidden="true">{value}</span>:null;
  const tasks=[
    {key:'explore' as const,label:t('Explore'),short:t('Explore'),icon:<Compass size={20} aria-hidden="true"/>,badge:null},
    {key:'work' as const,label:t('My work'),short:t('Work'),icon:<ClipboardList size={20} aria-hidden="true"/>,badge:count(draftCount),
      ...(draftCount?{description:t('{count} drafts',{count:draftCount})}:{})},
    {key:'paths' as const,label:t('Paths'),short:t('Paths'),icon:<Route size={20} aria-hidden="true"/>,badge:null},
    {key:'osm' as const,label:t('OpenStreetMap'),short:t('OSM'),icon:<MapIcon size={20} aria-hidden="true"/>,badge:null},
    {key:'discovery' as const,label:t('Discovery'),short:t('Discovery'),icon:<ScanSearch size={20} aria-hidden="true"/>,badge:null},
    {key:'offline' as const,label:t('Offline'),short:t('Offline'),icon:<Download size={20} aria-hidden="true"/>,badge:count(pendingCount),
      ...(pendingCount?{description:t('{count} changes waiting to sync',{count:pendingCount})}:{})},
  ];
  return <>
    {menuOpen?<div className="workspace-menu-backdrop" aria-hidden="true" onClick={()=>onMenu(false)}/>:null}
    <nav id="workspace-menu" className="workspace-task-rail workspace-panel-launcher" aria-label={t('Workspaces')} data-open={menuOpen}
      onKeyDown={event=>{if(event.key==='Escape')onMenu(false);}}>
      <span className="workspace-rail-caption"><Layers3 size={16} aria-hidden="true"/>{t('Workspace')}
        <Button type="text" size="small" className="workspace-menu-close" icon={<X size={16}/>} aria-label={t('Close menu')} onClick={()=>onMenu(false)}/></span>
      {add?<div className="workspace-rail-add">{add}</div>:null}
      {tasks.map(task=><Button key={task.key} type="text" icon={task.icon} {...('description' in task?{'aria-description':task.description,title:task.description}:{})}
        data-destination={task.key} aria-current={destination===task.key?'page':undefined} onClick={()=>{onMenu(false);onDestination(task.key);}}>
        <span>{task.label}</span>{task.badge}
      </Button>)}
    </nav>
    <nav className="workspace-bottom-navigation" aria-label={t('Field navigation')}>
      {tasks.slice(0,2).map(task=><Button key={task.key} type="text" icon={task.icon} {...('description' in task?{'aria-description':task.description,title:task.description}:{})}
        data-destination={task.key} aria-label={task.short} aria-current={destination===task.key?'page':undefined} onClick={()=>onDestination(task.key)}>{task.short}{task.badge}</Button>)}
      {add?<div className="workspace-bottom-proposal">{add}</div>:null}
      {tasks.slice(2).map(task=><Button key={task.key} type="text" icon={task.icon} {...('description' in task?{'aria-description':task.description,title:task.description}:{})}
        data-destination={task.key} aria-label={task.short} aria-current={destination===task.key?'page':undefined} onClick={()=>onDestination(task.key)}>{task.short}{task.badge}</Button>)}
    </nav>
  </>;
}

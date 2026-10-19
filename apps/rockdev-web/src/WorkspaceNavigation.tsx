import {Button,Dropdown} from 'antd';
import {Compass,Download,Layers3,List,Map,Route,ScanSearch,Settings2,MoreHorizontal} from 'lucide-react';
import type {ReactNode} from 'react';
import {useLanguage} from './language.js';
import type {MainView} from './workspace-location.js';

export type TaskDestination='explore'|'paths'|'discovery'|'offline'|'administration';
type Props={destination:TaskDestination;view:MainView;canAdmin:boolean;pendingCount:number;
  onDestination:(destination:TaskDestination)=>void;onView:(view:MainView)=>void;proposal?:ReactNode};

/** Both layouts invoke the same navigation actions and permission decisions. */
export function WorkspaceNavigation({destination,view,canAdmin,pendingCount,onDestination,onView,proposal}:Props){
  const {t}=useLanguage();
  const tasks=[
    {key:'explore' as const,label:t('Explore'),icon:<Compass size={20} aria-hidden="true"/>},
    {key:'paths' as const,label:t('Approach Paths & Trails'),icon:<Route size={20} aria-hidden="true"/>},
    {key:'discovery' as const,label:t('Discovery'),icon:<ScanSearch size={20} aria-hidden="true"/>},
    {key:'offline' as const,label:t('Offline & Sync'),icon:<Download size={20} aria-hidden="true"/>},
    ...(canAdmin?[{key:'administration' as const,label:t('Administration'),icon:<Settings2 size={20} aria-hidden="true"/>}]:[]),
  ];
  return <>
    <nav className="workspace-task-rail workspace-panel-launcher" aria-label={t('Workspaces')}>
      <span className="workspace-rail-caption"><Layers3 size={16} aria-hidden="true"/>{t('Workspace')}</span>
      {tasks.map(task=><Button key={task.key} type="text" icon={task.icon}
        aria-current={destination===task.key?'page':undefined} onClick={()=>onDestination(task.key)}>
        <span>{task.label}</span>{task.key==='offline'&&pendingCount>0?<span className="workspace-queue-count">{pendingCount}</span>:null}
      </Button>)}
    </nav>
    <nav className="workspace-bottom-navigation" aria-label={t('Field navigation')}>
      <Button type="text" icon={<Map size={21} aria-hidden="true"/>} aria-current={destination==='explore'&&view==='map'?'page':undefined}
        onClick={()=>onView('map')}>{t('Map')}</Button>
      <Button type="text" icon={<List size={21} aria-hidden="true"/>} aria-current={destination==='explore'&&view==='browse'?'page':undefined}
        onClick={()=>onView('browse')}>{t('List')}</Button>
      {proposal?<div className="workspace-bottom-proposal">{proposal}</div>:null}
      <Button type="text" icon={<Download size={21} aria-hidden="true"/>} aria-label={t('Offline & Sync')}
        aria-current={destination==='offline'?'page':undefined} onClick={()=>onDestination('offline')}>
        {t('Offline')}{pendingCount>0?<span className="workspace-queue-count">{pendingCount}</span>:null}
      </Button>
      <Dropdown trigger={['click']} placement="topRight" menu={{items:tasks.filter(task=>['paths','discovery','administration'].includes(task.key))
        .map(task=>({key:task.key,label:task.label,icon:task.icon})),onClick:({key})=>onDestination(key as TaskDestination)}}>
        <Button type="text" icon={<MoreHorizontal size={21} aria-hidden="true"/>} aria-haspopup="menu"
          data-active={['paths','discovery','administration'].includes(destination)}>{t('More')}</Button>
      </Dropdown>
    </nav>
  </>;
}

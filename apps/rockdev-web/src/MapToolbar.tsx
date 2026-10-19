import {Button,Tooltip} from 'antd';
import {Crosshair,LocateFixed,Navigation,Ruler} from 'lucide-react';
import {useLanguage} from './language.js';

export type MapToolKey='locate'|'route'|'measure'|'inspect';
/** Map tools have one home; context-menu entries are shortcuts into these same tools. */
export function MapToolbar({active,routeAvailable,locating,onTool}:{active:readonly MapToolKey[];routeAvailable:boolean;locating:boolean;onTool:(tool:MapToolKey)=>void}){
  const {t}=useLanguage();
  const tools=[
    {key:'locate' as const,label:t('Show my location'),icon:<LocateFixed size={18} aria-hidden="true"/>},
    {key:'route' as const,label:t(routeAvailable?'Route':'Routing is unavailable'),icon:<Navigation size={18} aria-hidden="true"/>,disabled:!routeAvailable},
    {key:'measure' as const,label:t('Measure distance'),icon:<Ruler size={18} aria-hidden="true"/>},
    {key:'inspect' as const,label:t('Inspect a point'),icon:<Crosshair size={18} aria-hidden="true"/>},
  ];
  return <div className="map-toolbar" role="toolbar" aria-label={t('Map tools')}>
    {tools.map(tool=><Tooltip key={tool.key} title={tool.label} placement="left"><Button aria-label={tool.label} aria-pressed={active.includes(tool.key)}
      type={active.includes(tool.key)?'primary':'default'} icon={tool.icon} disabled={'disabled' in tool&&tool.disabled===true}
      loading={tool.key==='locate'&&locating} onClick={()=>onTool(tool.key)}/></Tooltip>)}
  </div>;
}

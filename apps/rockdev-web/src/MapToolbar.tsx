import {Button,Tooltip} from 'antd';
import {Info,Navigation,Ruler} from 'lucide-react';
import {useLanguage} from './language.js';

export type MapToolKey='route'|'measure'|'inspect';
// Touch devices keep a tapped tooltip open over the map; the accessible name is enough there.
const hoverTooltips=typeof window!=='undefined'&&window.matchMedia?.('(hover: hover) and (pointer: fine)').matches===true;

/** Map tools have one home; context-menu entries are shortcuts into these same tools.
 * Showing your location is the separate floating control, which also reports its status. */
export function MapToolbar({active,routeAvailable,onTool}:{active:readonly MapToolKey[];routeAvailable:boolean;onTool:(tool:MapToolKey)=>void}){
  const {t}=useLanguage();
  const tools=[
    ...(routeAvailable?[{key:'route' as const,label:t('Route'),icon:<Navigation size={18} aria-hidden="true"/>}]:[]),
    {key:'measure' as const,label:t('Measure distance'),icon:<Ruler size={18} aria-hidden="true"/>},
    {key:'inspect' as const,label:t('Inspect a point'),icon:<Info size={18} aria-hidden="true"/>},
  ];
  return <div className="map-toolbar" role="toolbar" aria-label={t('Map tools')}>
    {tools.map(tool=>{const button=<Button key={tool.key} aria-label={tool.label} aria-pressed={active.includes(tool.key)}
      type={active.includes(tool.key)?'primary':'default'} icon={tool.icon} onClick={()=>onTool(tool.key)}/>;
      return hoverTooltips?<Tooltip key={tool.key} title={tool.label} placement="left">{button}</Tooltip>:button;})}
  </div>;
}

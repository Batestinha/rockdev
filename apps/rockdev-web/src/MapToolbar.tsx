import {Button,Tooltip} from 'antd';
import {Info,Navigation,Ruler} from 'lucide-react';
import {useLanguage} from './language.js';
import {themedMessage} from './antd-feedback.js';

export type MapToolKey='route'|'measure'|'inspect';
// Touch devices keep a tapped tooltip open over the map; the accessible name is enough there.
const hoverTooltips=typeof window!=='undefined'&&window.matchMedia?.('(hover: hover) and (pointer: fine)').matches===true;

export interface ThreeDTool {active:boolean;loading:boolean;unavailableReason?:string|undefined;onToggle:()=>void}
/** Map tools have one home; context-menu entries are shortcuts into these same tools.
 * Showing your location is the separate floating control, which also reports its status. */
export function MapToolbar({active,routeAvailable,onTool,threeD}:{active:readonly MapToolKey[];routeAvailable:boolean;onTool:(tool:MapToolKey)=>void;threeD?:ThreeDTool}){
  const {t}=useLanguage();
  // 3D is a view toggle, so it is a switch; when it cannot start, tapping explains why instead of doing nothing.
  const threeDButton=threeD?<Button key="3d" role="switch" aria-checked={threeD.active} aria-label={t('Enable 3D view')}
    {...(threeD.unavailableReason&&!threeD.active?{'aria-description':t(threeD.unavailableReason)}:{})}
    className="map-toolbar-3d" type={threeD.active?'primary':'default'} loading={threeD.loading&&threeD.active}
    onClick={()=>{if(threeD.unavailableReason&&!threeD.active){void themedMessage.info(t(threeD.unavailableReason));return;}threeD.onToggle();}}>{threeD.loading&&threeD.active?null:'3D'}</Button>:null; // The spinner replaces the label inside the 40px button.
  const tools=[
    ...(routeAvailable?[{key:'route' as const,label:t('Route'),icon:<Navigation size={18} aria-hidden="true"/>}]:[]),
    {key:'measure' as const,label:t('Measure distance'),icon:<Ruler size={18} aria-hidden="true"/>},
    {key:'inspect' as const,label:t('Inspect a point'),icon:<Info size={18} aria-hidden="true"/>},
  ];
  return <div className="map-toolbar" role="toolbar" aria-label={t('Map tools')}>
    {tools.map(tool=>{const button=<Button key={tool.key} aria-label={tool.label} aria-pressed={active.includes(tool.key)}
      type={active.includes(tool.key)?'primary':'default'} icon={tool.icon} onClick={()=>onTool(tool.key)}/>;
      return hoverTooltips?<Tooltip key={tool.key} title={tool.label} placement="left">{button}</Tooltip>:button;})}
    {threeDButton&&hoverTooltips?<Tooltip title={threeD?.unavailableReason&&!threeD.active?t(threeD.unavailableReason):t('3D view')} placement="left">{threeDButton}</Tooltip>:threeDButton}
  </div>;
}

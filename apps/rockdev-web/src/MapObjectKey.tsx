import type {DiscoverySources} from '@topomare/rockdev-contracts';
import {opportunityClassLabel} from './opportunity-class-label.js';
import {Typography} from 'antd';
import {MapVectorSymbol} from './MapVectorSymbol.js';


import {LegendToggleRow,SectorAccessLegend,LegendHelp,useExplorerLanguage,DIRECT_OPPORTUNITY_HELP,AREA_OPPORTUNITY_HELP,SEARCH_AREA_LEGEND_HELP,OPPORTUNITY_LEGEND_HELP} from '@topomare/rockexplorer';
import {mapVectorKindGroups,mapVectorSections,toggleMapVectorGroup,type MapVectorKind} from './map-vector-filter.js';

/** One section's symbols with their own toggles, whatever is currently filtered, so any of them can be turned back on.
 * Places (boulders and containers) come from the shared places legend; this draws the search-area and opportunity rows. */
export function MapObjectRows({title,sources,kinds,onKinds}:{title:string;sources?:DiscoverySources|undefined;kinds?:readonly MapVectorKind[]|undefined;onKinds?:((kinds:MapVectorKind[])=>void)|undefined}){
  const {t}=useExplorerLanguage(),section=mapVectorSections.find(item=>item.title===title);if(!section)return null;
  return <>
    {mapVectorKindGroups.filter(group=>section.kinds.includes(group.id)).map(group=>{const label=opportunityClassLabel(group.id,t(group.label),sources);
      return <div key={group.id}>{kinds&&onKinds?<LegendToggleRow symbol={<MapVectorSymbol kind={group.id}/>} label={label.short} title={label.full} help={kindHelp(group.id,label.sources,t)}
        checked={group.kinds.some(kind=>kinds.includes(kind))} onChange={on=>onKinds(toggleMapVectorGroup(kinds,group.kinds,on))}/>
        :<span className="legend-row"><MapVectorSymbol kind={group.id}/><span>{label.short}</span>{kindHelp(group.id,label.sources,t)?<LegendHelp label={label.short}>{kindHelp(group.id,label.sources,t)!}</LegendHelp>:null}</span>}
        {group.id==='SECTOR'?<SectorAccessLegend/>:null}</div>;})}</>;
}
/** Shared by the map key and the standalone legend so the grouping stays consistent. */
export function MapObjectKey({kinds,places=true,candidates=true,sources}:{sources?:DiscoverySources|undefined;kinds:readonly MapVectorKind[];places?:boolean;candidates?:boolean}){
  const {t}=useExplorerLanguage();
  return <>{mapVectorSections.map(section=>{
    const groups=mapVectorKindGroups.filter(group=>section.kinds.includes(group.id)&&group.kinds.some(kind=>kinds.includes(kind))&&
      (group.id==='MACHINE_BOULDER'?candidates:group.id==='BOULDER'||group.id==='SECTOR'||group.id==='AREA'||group.id==='REGION'?places:places||candidates));
    if(!groups.length)return null;
    return <section className="map-key-object-group" aria-label={t(section.title)} key={section.title}>
      <Typography.Text strong>{t(section.title)}</Typography.Text>
      <LegendHelp label={t(section.title)}>{t(section.title==='Search areas'?SEARCH_AREA_LEGEND_HELP:section.title==='Opportunities'?OPPORTUNITY_LEGEND_HELP:section.description)}</LegendHelp>
      {groups.map(group=>{const label=opportunityClassLabel(group.id,t(group.label),sources);return <div key={group.id}><span className="legend-row"><MapVectorSymbol kind={group.id}/><span>{label.short}</span>{kindHelp(group.id,label.sources,t)?<LegendHelp label={label.short}>{kindHelp(group.id,label.sources,t)!}</LegendHelp>:null}</span>{group.id==='SECTOR'?<SectorAccessLegend/>:null}</div>;})}
    </section>;
  })}
  </>;
}

function kindHelp(kind:MapVectorKind,sources:string[],t:(key:string,values?:Record<string,string|number>)=>string){
  const text=kind==='MACHINE_BOULDER'||kind==='MACHINE_CLIFF'?DIRECT_OPPORTUNITY_HELP:
    ['COMPLEX_CLUSTER','EXPOSED_BEDROCK','ROCKFALL_RECEIVING','UNCLASSIFIED'].includes(kind)?AREA_OPPORTUNITY_HELP:undefined;
  return text?t(text)+(sources.length?' '+t('Available sources: {sources}',{sources:sources.join(', ')}):''):undefined;
}

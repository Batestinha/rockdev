import type {DiscoverySources} from '@topomare/rockdev-contracts';
import {opportunityClassLabel} from './opportunity-class-label.js';
import {Typography} from 'antd';
import {MapVectorSymbol} from './MapVectorSymbol.js';
import {useLanguage} from './language.js';
import {LegendToggleRow,SectorAccessLegend,type LegendToggle} from '@topomare/rockexplorer';
import {mapVectorKindGroups,mapVectorSections,toggleMapVectorGroup,type MapVectorKind} from './map-vector-filter.js';

/** One section's symbols with their own toggles, whatever is currently filtered, so any of them can be turned back on. */
export function MapObjectRows({title,sources,kinds,onKinds,parkingToggle,approachesToggle}:{title:string;sources?:DiscoverySources|undefined;kinds?:readonly MapVectorKind[]|undefined;onKinds?:((kinds:MapVectorKind[])=>void)|undefined;parkingToggle?:LegendToggle|undefined;approachesToggle?:LegendToggle|undefined}){
  const {t}=useLanguage(),section=mapVectorSections.find(item=>item.title===title);if(!section)return null;
  return <><Typography.Paragraph type="secondary">{t(section.description)}</Typography.Paragraph>
    {mapVectorKindGroups.filter(group=>section.kinds.includes(group.id)).map(group=>{const label=opportunityClassLabel(group.id,t(group.label),sources);
      return <div key={group.id}>{kinds&&onKinds?<LegendToggleRow symbol={<MapVectorSymbol kind={group.id}/>} label={label.short} title={label.full}
        checked={group.kinds.some(kind=>kinds.includes(kind))} onChange={on=>onKinds(toggleMapVectorGroup(kinds,group.kinds,on))}/>
        :<span className="legend-row"><MapVectorSymbol kind={group.id}/><span title={label.full} aria-label={label.full}>{label.short}</span></span>}
        {group.id==='SECTOR'?<SectorAccessLegend parkingToggle={parkingToggle} approachesToggle={approachesToggle}/>:null}</div>;})}</>;
}
/** Shared by the map key and the standalone legend so the grouping stays consistent. */
export function MapObjectKey({kinds,places=true,candidates=true,sources}:{sources?:DiscoverySources|undefined;kinds:readonly MapVectorKind[];places?:boolean;candidates?:boolean}){
  const {t}=useLanguage();
  return <>{mapVectorSections.map(section=>{
    const groups=mapVectorKindGroups.filter(group=>section.kinds.includes(group.id)&&group.kinds.some(kind=>kinds.includes(kind))&&
      (group.id==='MACHINE_BOULDER'?candidates:group.id==='BOULDER'||group.id==='SECTOR'||group.id==='AREA'||group.id==='REGION'?places:places||candidates));
    if(!groups.length)return null;
    return <section className="map-key-object-group" aria-label={t(section.title)} key={section.title}>
      <Typography.Text strong>{t(section.title)}</Typography.Text>
      <Typography.Paragraph type="secondary">{t(section.description)}</Typography.Paragraph>
      {groups.map(group=>{const label=opportunityClassLabel(group.id,t(group.label),sources);return <div key={group.id}><span className="legend-row"><MapVectorSymbol kind={group.id}/><span title={label.full} aria-label={label.full}>{label.short}</span></span>{group.id==='SECTOR'?<SectorAccessLegend/>:null}</div>;})}
    </section>;
  })}
    <Typography.Paragraph type="secondary">{t('Magnifying glasses mark opportunities. Nearby opportunities share a numbered cluster; zoom in to see individual markers.')}</Typography.Paragraph>
  </>;
}

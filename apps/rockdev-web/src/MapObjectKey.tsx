import {Typography} from 'antd';
import {MapVectorSymbol} from './MapVectorSymbol.js';
import {useLanguage} from './language.js';
import {mapVectorKindGroups,mapVectorSections,type MapVectorKind} from './map-vector-filter.js';

/** Shared by the map key and the standalone legend so the grouping stays consistent. */
export function MapObjectKey({kinds,places=true,candidates=true}:{kinds:readonly MapVectorKind[];places?:boolean;candidates?:boolean}){
  const {t}=useLanguage();
  return <>{mapVectorSections.map(section=>{
    const groups=mapVectorKindGroups.filter(group=>section.kinds.includes(group.id)&&kinds.includes(group.id)&&
      (group.id==='MACHINE_BOULDER'?candidates:group.id==='BOULDER'||group.id==='SECTOR'||group.id==='AREA'||group.id==='REGION'||group.id==='MANUAL_SEARCH_AREA'?places:places||candidates));
    if(!groups.length)return null;
    return <section className="map-key-object-group" aria-label={t(section.title)} key={section.title}>
      <Typography.Text strong>{t(section.title)}</Typography.Text>
      <Typography.Paragraph type="secondary">{t(section.description)}</Typography.Paragraph>
      {groups.map(group=><span className="legend-row" key={group.id}><MapVectorSymbol kind={group.id}/><span>{t(group.label)}</span></span>)}
    </section>;
  })}
    <Typography.Paragraph type="secondary">{t('Magnifying glasses mark opportunities. Nearby opportunities share a numbered cluster; zoom in to see individual markers.')}</Typography.Paragraph>
  </>;
}

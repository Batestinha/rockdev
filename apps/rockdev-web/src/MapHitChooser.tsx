import {useEffect,useState} from 'react';
import {Button,Space,Typography} from 'antd';
import type {MapHit,MapHitCollection} from './map-hits.js';
import {useLanguage} from './language.js';
const PAGE_SIZE=50;
export function MapHitChooser({collection,onSelect,onHighlight,onZoom}:{collection:MapHitCollection;onSelect:(hit:MapHit)=>void;
  onHighlight:(hit:MapHit|undefined)=>void;onZoom:()=>void}){
  const {t}=useLanguage(),[page,setPage]=useState(0),pages=Math.max(1,Math.ceil(collection.hits.length/PAGE_SIZE));
  useEffect(()=>{setPage(current=>Math.min(current,pages-1));onHighlight(undefined);},[collection,pages]);
  useEffect(()=>()=>onHighlight(undefined),[onHighlight]);
  return <Space direction="vertical" className="map-hit-chooser">
    <Typography.Text>{t('{count} objects at this location',{count:collection.hits.length})}</Typography.Text>
    {collection.truncated?<Typography.Text type="secondary">{t('More objects overlap here. Zoom to separate or narrow the filters.')}</Typography.Text>:null}
    {collection.hits.length===0?<Typography.Text role="status">{t('No matching objects remain. Change the filters or choose another location.')}</Typography.Text>:null}
    {collection.hits.slice(page*PAGE_SIZE,(page+1)*PAGE_SIZE).map(hit=><Button key={hit.key} className="map-hit-choice"
      onMouseEnter={()=>onHighlight(hit)} onMouseLeave={()=>onHighlight(undefined)} onFocus={()=>onHighlight(hit)} onBlur={()=>onHighlight(undefined)} onClick={()=>onSelect(hit)}>
      <strong>{hit.name}</strong><span>{t(hit.objectType)}{hit.stage?` · ${t(hit.stage)}`:''}</span>{hit.context?<small>{hit.context}</small>:null}
    </Button>)}
    {pages>1?<Space><Button disabled={page===0} onClick={()=>setPage(value=>value-1)}>{t('Previous')}</Button><span>{page+1} / {pages}</span>
      <Button disabled={page+1>=pages} onClick={()=>setPage(value=>value+1)}>{t('Next')}</Button></Space>:null}
    <Button disabled={!collection.hits.length} onClick={onZoom}>{t('Zoom to separate')}</Button>
  </Space>;
}

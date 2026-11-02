import {useLanguage} from './language.js';
import {MAP_OBJECT_ZOOMS} from '@topomare/rockexplorer/map/zoom-levels';
import {Switch,Typography} from 'antd';
import {useEffect,useState} from 'react';
import {OSM_LAYER_STORAGE_KEY,parseOsmLayerPreferences} from './osm-layer-preferences.js';
export function useOsmLayers() {
  const [layers,setLayers]=useState(()=>{try{return parseOsmLayerPreferences(localStorage.getItem(OSM_LAYER_STORAGE_KEY));}
    catch{return parseOsmLayerPreferences(null);}});
  useEffect(()=>{try{localStorage.setItem(OSM_LAYER_STORAGE_KEY,JSON.stringify(layers));}catch{/* Storage may be disabled. */}},[layers]);
  return {layers,setLayers};
}
export function OsmLayerControls({trails,pois,onTrails,onPois,trailsAvailable,poisAvailable,zoom=0}:{
  trails:boolean;pois:boolean;onTrails:(v:boolean)=>void;onPois:(v:boolean)=>void;
  trailsAvailable:boolean;poisAvailable:boolean;zoom?:number;
}) {
  const {t}=useLanguage();
  return <>{([{id:'trails',title:t("OSM trails"),enabled:trails,available:trailsAvailable,onChange:onTrails},
    {id:'pois',title:t("OSM points of interest"),enabled:pois,available:poisAvailable,onChange:onPois}]).map(layer=><div className="raster-layer-row" key={layer.id}>
    <div className="map-tool-toggle"><Typography.Text strong>{layer.title}</Typography.Text>
      <Switch size="small" aria-label={t("Show {value1}", {value1: layer.title})} checked={layer.enabled} disabled={!layer.available} onChange={layer.onChange}/></div>
    {!layer.available?<Typography.Text type="secondary">{t("Source unavailable in this map.")}</Typography.Text>:
      layer.enabled&&zoom<(layer.id==='trails'?MAP_OBJECT_ZOOMS.trails:MAP_OBJECT_ZOOMS.namedPois)?<Typography.Text type="secondary">{t("Zoom in to see {value1}.", {value1: layer.id==='trails' ? t("trails") : t("points of interest")})}</Typography.Text>:null}
  </div>)}</>;
}

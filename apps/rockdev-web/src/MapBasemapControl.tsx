import { Segmented } from "@topomare/ui";

import {useLanguage} from './language.js';
import type {MapBasemap} from './map-presentation.js';
export function MapBasemapControl({value,onChange,disabled}:{value:MapBasemap;onChange:(value:MapBasemap)=>void;disabled:boolean}){
  const {t}=useLanguage();return <Segmented block aria-label={t('Basemap')} value={value} disabled={disabled} options={[{value:'TOPOGRAPHIC',label:t('Topographic')},{value:'PLAIN',label:t('Plain')}]} onChange={value=>onChange(value as MapBasemap)} />;
}

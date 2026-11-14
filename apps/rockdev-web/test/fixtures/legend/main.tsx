import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ExplorerProvider} from '@topomare/rockexplorer';
import {ConfigProvider} from 'antd';
import type {DiscoverySources} from '@topomare/rockdev-contracts';
import 'antd/dist/reset.css';
import '@topomare/rockexplorer/styles.css';
import '../../../src/styles.css';
import {MapKey} from '../../../src/MapKey.js';
import {LanguageProvider,useLanguage} from '../../../src/language.js';
import {mapVectorKinds,mapVectorStages,type MapVectorKind} from '../../../src/map-vector-filter.js';
import {publishPreferences} from '../../../src/workspace-preferences.js';
import {applicationTheme} from '../../../src/application-theme.js';
const language=new URLSearchParams(location.search).get('language')==='pt'?'pt':'en';
const theme=new URLSearchParams(location.search).get('theme')==='dark'?'dark':'light';
publishPreferences({language,theme});document.documentElement.lang=language;
const sources={schemaVersion:1,sources:[{key:'LIDAR_SCANNER',label:'Scanner',enabled:true,candidateClasses:['MACHINE_CLIFF']}]} as DiscoverySources;
function Legend(){
  const {t,dateLocale}=useLanguage(),[open,setOpen]=useState(true),[kinds,setKinds]=useState<MapVectorKind[]>([...mapVectorKinds]),[bustedSearch,setBustedSearch]=useState(false),[bustedOpportunities,setBustedOpportunities]=useState(false);
  return <ExplorerProvider t={t} locale={dateLocale}><MapKey open={open} onOpenChange={setOpen} content={{sources,places:true,candidates:true,kinds,stages:mapVectorStages,onKinds:setKinds,
    bustedSearchAreas:{checked:bustedSearch,onChange:setBustedSearch},bustedOpportunities:{checked:bustedOpportunities,onChange:setBustedOpportunities},
    approaches:true,osmTrails:false,rockdevTrails:false,roads:false,viaFerratas:false,officialRoutes:false,outdoor:false,pois:false,rasters:[],scanCoverage:true}}/></ExplorerProvider>;
}
createRoot(document.getElementById('root')!).render(<ConfigProvider theme={applicationTheme(theme)}><LanguageProvider><Legend/></LanguageProvider></ConfigProvider>);

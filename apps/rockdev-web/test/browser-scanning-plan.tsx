// Development fixture. The runner serves only retained test responses on loopback.
import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ConfigProvider,theme} from 'antd';
import {ScanningPlanPanel} from '../src/ScanningPlanPanel.js';
import {NotificationCenter} from '../src/NotificationCenter.js';
import {RockdevOfflineProvider} from '../src/RockdevOfflineContext.js';
import {LanguageProvider} from '../src/language.js';
import {publishPreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';
const noop=()=>undefined;
function Fixture(){
  const [admin,setAdmin]=useState(true);
  Object.assign(window,{scanningFixture:{setAdmin}});
  return <ConfigProvider theme={{algorithm:theme.darkAlgorithm}}><RockdevOfflineProvider session={{authenticated:true,user:{id:'10000000-0000-4000-8000-000000000099',displayName:'Isolated browser fixture'}}}>
    <main style={{maxWidth:1000,margin:'auto',padding:20}}><NotificationCenter canAdmin={admin}/>
      <ScanningPlanPanel online canAdmin={admin} viewport={{west:-9.2,south:38.2,east:-8.9,north:38.6}}
        drawnArea={undefined} referencePoint={undefined} onDrawArea={noop} onPickPoint={noop} onPickOrigin={noop} onPreviewMap={noop}
        onOrigin={noop} onLocate={noop} onApplied={noop} onStatus={noop}/>
    </main></RockdevOfflineProvider></ConfigProvider>;
}
publishPreferences({language:'en'});
createRoot(document.getElementById('root')!).render(<LanguageProvider><Fixture/></LanguageProvider>);

import "../src/ui.css";
import { AppearanceProvider } from "@topomare/ui";
import {createRoot} from 'react-dom/client';
import {useEffect,useState} from 'react';

import type {DiscoveryProgress} from '@topomare/rockdev-contracts';
import {DiscoveryProgressPanel} from '../src/DiscoveryProgressPanel.js';
import {LanguageProvider,useLanguage} from '../src/language.js';
import {initializePreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';
type Result={passed:boolean;checks:{name:string;passed:boolean}[];snapshots:Record<string,{progress:DiscoveryProgress}>;error?:string};
const exposed=window as unknown as {activityValidation?:Result;activityFixture?:unknown};
initializePreferences({language:'en',theme:'light'});
function Fixture(){
  const {setLanguage}=useLanguage();
  const [result,setResult]=useState<Result>(),[chosen,setChosen]=useState('historical'),[busy,setBusy]=useState(false),[dark,setDark]=useState(false),[offline,setOffline]=useState(false),[details,setDetails]=useState(false);
  const progress=result?.snapshots?.[chosen]?.progress;
  useEffect(()=>{exposed.activityFixture={chosen,progress};},[chosen,progress]);
  useEffect(()=>{document.documentElement.dataset.theme=dark?'dark':'light';},[dark]);
  return <AppearanceProvider app="fixture" theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}><main style={{maxWidth:800,padding:16,margin:'auto',background:dark?'#141414':'white',color:dark?'white':'#222'}}>
    <h1>Scanner activity verification</h1><button data-run disabled={busy} onClick={()=>{setBusy(true);void fetch('/__validation/postgis',{method:'POST'}).then(r=>r.json()).then(value=>{exposed.activityValidation=value;setResult(value);setBusy(false);});}}>Check activity</button>
    <p role="status">{busy?'Checking…':result?(result.passed?'Checks passed':'Checks failed'):'Ready'}</p>
    <p><button data-language="en" onClick={()=>setLanguage('en')}>English</button> <button data-language="pt" onClick={()=>setLanguage('pt')}>Português</button> <button data-theme onClick={()=>setDark(!dark)}>Change theme</button> <button data-offline onClick={()=>setOffline(!offline)}>Change connection</button></p>
    {result?.snapshots?<label>Activity case <select data-case value={chosen} onChange={e=>setChosen(e.target.value)}>{Object.keys(result.snapshots).map(name=><option key={name} value={name}>{name}</option>)}</select></label>:null}
    <div data-panel><DiscoveryProgressPanel online={!offline} canAdmin={false} progress={progress} coverage={undefined} error={undefined} stale={offline} coverageVisible={false} coverageStale={false} coverageMode="LIDAR" selected={undefined} onSelect={()=>{}} detailsOpen={details} onDetailsOpen={setDetails} onBack={()=>setDetails(false)} onLocate={()=>{}} onRefresh={()=>{}} visibleCandidates={0} filtered={false}/></div>
    <details><summary>Validation evidence</summary><pre style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(result?.checks??result,null,2)}</pre></details>
  </main></AppearanceProvider>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><Fixture/></LanguageProvider>);

import "../src/ui.css";
import { AppearanceProvider } from "@topomare/ui";
import {createRoot} from 'react-dom/client';
import {useState} from 'react';

import {RockdevOfflineProvider} from '../src/RockdevOfflineContext.js';
import {PhotoUploadsProvider} from '../src/PhotoUploads.js';
import {ScannerRevisionHistory} from '../src/ScannerRevisionHistory.js';
import {DetectorReviewPanel} from '../src/DetectorReviewPanel.js';
import {LanguageProvider,useLanguage} from '../src/language.js';
import {initializePreferences} from '../src/workspace-preferences.js';
import {zeroStatus} from '../../../scripts/tests/workspace-discovery-fixtures.mjs';
import type {DiscoveryCandidate,DiscoveryScannerHistory} from '@topomare/rockdev-contracts';
import '../src/styles.css';
type Result={passed:boolean;checks:{name:string;passed:boolean}[];snapshots?:{history:DiscoveryScannerHistory}&Record<string,DiscoveryCandidate>;error?:string};
initializePreferences({language:'en',theme:'light'});
function Fixture(){
 const {setLanguage}=useLanguage();
 const [result,setResult]=useState<Result>(),[selected,setSelected]=useState('stale'),[busy,setBusy]=useState(false);
 const [dark,setDark]=useState(false),[revisions,setRevisions]=useState<string[]>();
 return <AppearanceProvider app="fixture" theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}><main style={{maxWidth:700,padding:16,margin:'auto',background:dark?'#141414':'white',color:dark?'white':'#222'}}>
  <h1>Rescan replacement verification</h1><button data-run disabled={busy} onClick={()=>{setBusy(true);void fetch('/__validation/postgis',{method:'POST'}).then(r=>r.json()).then(value=>{
   (window as unknown as {rescanValidation:Result}).rescanValidation=value;setResult(value);setBusy(false);
  });}}>Run verification</button>
  <button data-native onClick={()=>{void fetch('/__validation/native',{method:'POST'}).then(r=>r.json()).then(value=>{(window as unknown as {nativeValidation:Result}).nativeValidation=value;});}}>Check native coverage</button>
  <p role="status">{busy?'Checking…':result?(result.passed?'Checks passed':'Checks failed'):'Ready'}</p>
  <p><button data-language="en" onClick={()=>setLanguage('en')}>English</button> <button data-language="pt" onClick={()=>setLanguage('pt')}>Português</button> <button data-theme onClick={()=>setDark(!dark)}>Change theme</button></p>
  {result?.snapshots?<><label>Evidence state <select value={selected} onChange={e=>setSelected(e.target.value)}>
   <option value="stale">Previous result</option><option value="reviewed">Reviewed place</option><option value="excluded">Policy exclusion</option><option value="older">Older revision</option><option value="superseded">Superseded revision</option></select></label>
   <ScannerRevisionHistory history={result.snapshots.history} selected={revisions} onChange={setRevisions} online={true} error={undefined}/>
   <output data-revision-selection style={{overflowWrap:"anywhere"}}>{JSON.stringify(revisions??[result.snapshots.history.currentRevision])}</output>
   <DetectorReviewPanel online={true} canReview={true} status={zeroStatus} candidate={result.snapshots[selected]}/></>:null}
  <details><summary>Validation evidence</summary><pre style={{whiteSpace:'pre-wrap'}}>{JSON.stringify(result?.checks??result,null,2)}</pre></details>
 </main></AppearanceProvider>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><RockdevOfflineProvider session={{authenticated:true,user:{id:"10000000-0000-4000-8000-000000000099",displayName:"Isolated rescan fixture"}}}><PhotoUploadsProvider><Fixture/></PhotoUploadsProvider></RockdevOfflineProvider></LanguageProvider>);

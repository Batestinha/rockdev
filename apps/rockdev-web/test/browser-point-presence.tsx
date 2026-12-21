import "../src/ui.css";
import { AppearanceProvider } from "@topomare/ui";
import {createRoot} from 'react-dom/client';
import {useEffect,useState} from 'react';
import {PhotoUploadsProvider} from '../src/PhotoUploads.js';

import {DiscoveryCandidateSchema,type DiscoveryCandidate} from '@topomare/rockdev-contracts';
import {DetectorReviewPanel} from '../src/DetectorReviewPanel.js';
import {LanguageProvider,useLanguage} from '../src/language.js';
import {initializePreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';
initializePreferences({language:'en',theme:'light'});
type Validation={passed:boolean;checks:{name:string;passed:boolean}[]};
const exposed=window as unknown as {budgetValidation?:Validation;presenceFixture?:{kind:string;language:string}};
function Fixture(){
 const {language,setLanguage,t}=useLanguage();
 const [candidates,setCandidates]=useState<DiscoveryCandidate[]>([]),[kind,setKind]=useState('BOULDER'),[dark,setDark]=useState(false),[busy,setBusy]=useState(false),[result,setResult]=useState<Validation>();
 useEffect(()=>{void fetch('/__fixture/candidates').then(r=>r.json()).then((rows:unknown[])=>setCandidates(rows.map(row=>DiscoveryCandidateSchema.parse(row))));},[]);
 useEffect(()=>{exposed.presenceFixture={kind,language};document.documentElement.dataset.theme=dark?'dark':'light';},[kind,language,dark]);
 return <AppearanceProvider app="fixture" theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}><main style={{maxWidth:800,padding:16,margin:'auto',background:dark?'#141414':'white',color:dark?'white':'#222'}}>
  <h1>Point-cloud detection acceptance</h1>
  <button data-run disabled={busy} style={{minHeight:44}} onClick={()=>{setBusy(true);void fetch('/__validation/postgis',{method:'POST'}).then(r=>r.json()).then(value=>{exposed.budgetValidation=value;setResult(value);setBusy(false);}).catch(error=>{const value={passed:false,checks:[],error:String(error)};exposed.budgetValidation=value;setResult(value);setBusy(false);});}}>Validate detection and queue recovery</button>
  <p role="status">{busy?'Checking…':result?(result.passed?'Checks passed':'Checks failed'):'Ready'}</p>
  <p><button data-language="en" style={{minHeight:44}} onClick={()=>setLanguage('en')}>English</button> <button data-language="pt" style={{minHeight:44}} onClick={()=>setLanguage('pt')}>Português</button> <button data-theme style={{minHeight:44}} onClick={()=>setDark(!dark)}>Change theme</button></p>
  <label>{t('Candidate')} <select data-case style={{minHeight:44,maxWidth:'100%'}} value={kind} onChange={e=>setKind(e.target.value)}><option>BOULDER</option><option>LOW_CLIFF</option><option>CLIFF_TO_APRON</option></select></label>
  <div data-panel><DetectorReviewPanel online={false} candidate={candidates.find(c=>c.candidateKind===kind)}/></div>
  <details><summary>Validation evidence</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere'}}>{JSON.stringify(result,null,2)}</pre></details>
 </main></AppearanceProvider>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><PhotoUploadsProvider><Fixture/></PhotoUploadsProvider></LanguageProvider>);

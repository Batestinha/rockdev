import "../src/ui.css";
import { Form } from "@topomare/ui";
import { AppearanceProvider } from "@topomare/ui";
import {useState} from 'react';
import {createRoot} from 'react-dom/client';

import {ExplorerProvider,ProblemDescription} from '@topomare/rockexplorer';
import {ProblemDescriptionInput} from '../src/ProblemDescriptionInput.js';
import {LanguageProvider} from '../src/language.js';
import {initializePreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';
initializePreferences({language:'en',theme:'light'});
const first='10000000-0000-4000-8000-000000000001',second='10000000-0000-4000-8000-000000000002';
function Fixture(){
 const [value,setValue]=useState('Start as '),[swapped,setSwapped]=useState(false);
 const references=[{id:first,name:swapped?'Problem 2':'Problem 1',number:swapped?2:1},{id:second,name:'North arête',number:swapped?1:2}];
 return <aside style={{width:288,maxWidth:'100%',padding:12,boxSizing:'border-box'}}>
  <Form layout="vertical"><label htmlFor="description">Description</label><ProblemDescriptionInput id="description" value={value} onChange={setValue} references={references}/></Form>
  <button onClick={()=>setSwapped(v=>!v)}>Move line across its neighbour</button>
  <output data-canonical style={{display:"block",overflowWrap:"anywhere"}}>{value}</output>
  <div data-rendered><ProblemDescription value={value} references={references}/></div>
 </aside>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><AppearanceProvider app="fixture" theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}><ExplorerProvider t={key=>key}><Fixture/></ExplorerProvider></AppearanceProvider></LanguageProvider>);

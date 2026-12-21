import "../src/ui.css";
import { AppearanceProvider } from "@topomare/ui";
import {useState} from 'react';
import {createRoot} from 'react-dom/client';

import {PhotoOrderEditor} from '../src/PhotoOrderEditor.js';
import {LanguageProvider} from '../src/language.js';
import {initializePreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';
initializePreferences({language:'en',theme:'light'});
const ids=[1,2,3].map(n=>`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`);
let state={schemaVersion:1,boulderId:ids[0],revision:1,photoIds:ids,numberingRevision:1,numberingPending:false,canReorder:true};
let conflict=false;
window.fetch=async(url,options)=>{
 if(String(url).includes('/photo-order')){
  if(options?.method==='PUT'){
   const body=JSON.parse(String(options.body));
   if(conflict){conflict=false;state={...state,revision:state.revision+1};return new Response(JSON.stringify({error:'archive_conflict'}),{status:409});}
   if(body.expectedRevision!==state.revision)return new Response('{}',{status:409});
   state={...state,photoIds:body.photoIds,revision:state.revision+1};
  }
  return new Response(JSON.stringify(state),{headers:{'content-type':'application/json'}});
 }
 return new Response('{}',{status:503});
};
function Fixture(){const [changes,setChanges]=useState(0);return <><PhotoOrderEditor boulderId={ids[0]!} onChanged={()=>setChanges(n=>n+1)}/>
 <output data-order>{state.photoIds.map(id=>ids.indexOf(id)+1).join(',')}</output><output data-changes>{changes}</output>
 <button onClick={()=>{conflict=true;}}>Simulate concurrent change</button></>;}
createRoot(document.getElementById('root')!).render(<LanguageProvider><AppearanceProvider app="fixture" theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}><Fixture/></AppearanceProvider></LanguageProvider>);

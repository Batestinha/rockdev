import "../src/ui.css";
import { AppearanceProvider } from "@topomare/ui";
// Isolated browser fixture for the real, durable collaborative problem editor.
import {createRoot} from 'react-dom/client';

import {useEffect,useState} from 'react';
import {RockdevProblemRecordV2Schema,type RockdevProblemRecordV2} from '@topomare/rockdev-contracts';
import {CollaborativeProblemEditor} from '../src/CollaborativeProblemEditor.js';
import {RockdevOfflineProvider} from '../src/RockdevOfflineContext.js';
import {LanguageProvider} from '../src/language.js';
import {publishPreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';
const session={authenticated:true as const,user:{id:'11111111-1111-4111-8111-111111111111',displayName:'Isolated fixture actor'}};
publishPreferences({language:new URLSearchParams(location.search).get('language')==='pt'?'pt':'en'});
function Fixture(){
  const [problem,setProblem]=useState<RockdevProblemRecordV2>();
  useEffect(()=>{void fetch('/fixture/problem').then(r=>r.json()).then(value=>setProblem(RockdevProblemRecordV2Schema.parse(value)));},[]);
  return <main style={{padding:16,width:500,maxWidth:'100%',boxSizing:'border-box'}}><h1>Edit problem</h1>
    {problem?<CollaborativeProblemEditor problem={problem} onActivity={()=>{}}/>:null}</main>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><AppearanceProvider app="fixture" theme={document.documentElement.dataset.theme === "dark" ? "dark" : "light"}><RockdevOfflineProvider session={session}>
  <Fixture/>
</RockdevOfflineProvider></AppearanceProvider></LanguageProvider>);

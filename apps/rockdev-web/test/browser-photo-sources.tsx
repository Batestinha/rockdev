import {useState} from 'react';
import {createRoot} from 'react-dom/client';
import {PhotoSourcePicker} from '../src/PhotoSourcePicker.js';
import {ProposalMenu} from '../src/ProposalMenu.js';
import {LanguageProvider} from '../src/language.js';
import {initializePreferences,publishPreferences} from '../src/workspace-preferences.js';
import '../src/styles.css';

initializePreferences({language:'en',theme:'light'});
const received:{name:string;type:string;bytes:number[]}[][]=[];
const methods:('coordinates'|'photo')[]=[];
let release:(()=>void)|undefined;
Object.assign(window,{photoSources:{received,methods,release:()=>release?.(),language:(language:'en'|'pt')=>publishPreferences({language})}});
function Fixture(){
  const [blocked,setBlocked]=useState(false),[hold,setHold]=useState(false);
  const collect=async(files:File[])=>{
    received.push(await Promise.all(files.map(async file=>({name:file.name,type:file.type,bytes:Array.from(new Uint8Array(await file.arrayBuffer()))}))));
    if(hold)await new Promise<void>(resolve=>{release=resolve;});
  };
  return <main style={{maxWidth:600,padding:12}}>
    <label><input type="checkbox" checked={blocked} onChange={e=>setBlocked(e.target.checked)}/>Disable selection</label>
    <label><input type="checkbox" checked={hold} onChange={e=>setHold(e.target.checked)}/>Hold selection</label>
    <PhotoSourcePicker multiple disabled={blocked} label="Attach photos" inputLabel="Choose boulder photos" onFiles={collect}/>
    <PhotoSourcePicker disabled={blocked} label="Replacement photo selection" inputLabel="Replacement photo" onFiles={collect}/>
    <ProposalMenu mobile={matchMedia('(max-width: 760px)').matches} photoEnabled canPhoto={!blocked}
      onChoose={method=>methods.push(method)}/>
  </main>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><Fixture/></LanguageProvider>);

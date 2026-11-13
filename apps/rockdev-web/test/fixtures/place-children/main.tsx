import React,{useState} from 'react';
import {createRoot} from 'react-dom/client';
import {ExplorerProvider} from '@topomare/rockexplorer';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
import {ClimbingExplorerIndex} from '@topomare/rockexplorer/climbing/explorer';
import {ClimbingEditorPlacesIndex} from '@topomare/rockexplorer/climbing/editor-places';
import {PlaceChildren} from '../../../src/PlaceChildren.js';
import {LanguageProvider} from '../../../src/language.js';
import {publishPreferences} from '../../../src/workspace-preferences.js';
publishPreferences({language:'en'});
const records=[ClimbingRecordSchema.parse({id:'offline-cliff',kind:'CLIFF',parentId:'other-sector',revision:1,name:'Offline unlocated cliff',
 description:'',visibility:'PUBLIC',stage:'DEVELOPMENT_ADVANCED',generated:false,
 spatial:{point:null,footprint:null,precision:'UNKNOWN',horizontalUncertaintyMetres:null,evidenceIds:[]},
 sources:[],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null})];
records.push(ClimbingRecordSchema.parse({...records[0],id:'other-sector',kind:'SECTOR',parentId:null,name:'Offline sector'}));
const offlinePlaces=new ClimbingEditorPlacesIndex(new ClimbingExplorerIndex(records.map(record=>({record,updatedAt:'2026-11-13T00:00:00Z'})),new Map(),'offline-fixture')).workspace().places;
function Fixture(){
 const [id,setId]=useState('sector'),[online,setOnline]=useState(true);
 return <><button onClick={()=>setId('other-sector')}>Other sector</button><button onClick={()=>setOnline(false)}>Go offline</button>
  <PlaceChildren placeId={id} online={online} offlinePlaces={offlinePlaces} revision={0}
   onSelect={id=>{document.body.dataset.selected=id;}} onHighlight={()=>{}}/>
 </>;
}
createRoot(document.getElementById('root')!).render(<LanguageProvider><ExplorerProvider t={key=>key}><Fixture/></ExplorerProvider></LanguageProvider>);

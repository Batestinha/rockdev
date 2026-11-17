import React from 'react';
import {createRoot} from 'react-dom/client';
import {RopedEditor} from '../../../src/RopedEditor.js';
import {LanguageProvider} from '../../../src/language.js';
import {RockdevOfflineProvider} from '../../../src/RockdevOfflineContext.js';
import {publishPreferences} from '../../../src/workspace-preferences.js';
import {ImportedClimbDetails} from '../../../src/ImportedClimbDetails.js';
import {ClimbingRecordSchema} from '@topomare/rockexplorer/climbing/model';
publishPreferences({language:'en'});
const session={authenticated:true as const,user:{id:'11111111-1111-4111-8111-111111111111',displayName:'Isolated fixture actor'}};
const creditKind=new URLSearchParams(location.search).get('credits');
const creditRecord=ClimbingRecordSchema.parse({id:'20000000-0000-4000-8000-000000000001',revision:1,kind:creditKind==='PROBLEM'?'PROBLEM':'ROUTE',name:'Credit fixture',
 description:'',parentId:null,visibility:'PUBLIC',stage:'DEVELOPMENT_ADVANCED',generated:false,
 spatial:{point:null,footprint:null,horizontalUncertaintyMetres:null,precision:'UNKNOWN',evidenceIds:[]},
 sources:[{sourceId:'guide',subjectId:'climb',title:'Cabo da Roca'}],characteristics:[],media:[],establishment:[],grade:null,sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null});
createRoot(document.getElementById('root')!).render(<LanguageProvider><RockdevOfflineProvider session={session}>
 {creditKind?<ImportedClimbDetails id={creditRecord.id} record={creditRecord}/>: 
  <RopedEditor create={{kind:'ROUTE',parentId:'sector'}} onClose={()=>{}} onSaved={()=>{document.body.dataset.saved='true';}}/>
 }
</RockdevOfflineProvider></LanguageProvider>);

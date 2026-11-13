import React from 'react';
import {createRoot} from 'react-dom/client';
import {RopedEditor} from '../../../src/RopedEditor.js';
import {LanguageProvider} from '../../../src/language.js';
import {RockdevOfflineProvider} from '../../../src/RockdevOfflineContext.js';
import {publishPreferences} from '../../../src/workspace-preferences.js';
publishPreferences({language:'en'});
const session={authenticated:true as const,user:{id:'11111111-1111-4111-8111-111111111111',displayName:'Isolated fixture actor'}};
createRoot(document.getElementById('root')!).render(<LanguageProvider><RockdevOfflineProvider session={session}>
  <RopedEditor create={{kind:'ROUTE',parentId:'sector'}} onClose={()=>{}} onSaved={()=>{document.body.dataset.saved='true';}}/>
</RockdevOfflineProvider></LanguageProvider>);

import {createRoot} from 'react-dom/client';
import {Application, AppearanceProvider} from '@topomare/ui';
import {ImportProposalBatch} from '../src/ImportProposalBatch.js';
import {LanguageProvider} from '../src/language.js';
import {initializePreferences} from '../src/workspace-preferences.js';
import '../src/ui.css';
import '../src/styles.css';

const theme=new URLSearchParams(location.search).get('theme')==='light'?'light':'dark';
initializePreferences({language:'en',theme});
const data={
  runId:'10000000-0000-4000-8000-000000000002',total:1,offset:0,
  items:[{id:'10000000-0000-4000-8000-000000000001',reviewSha256:'a'.repeat(64),
    state:'awaiting_review',climb:{name:'Fixture climb'}}],
};
createRoot(document.getElementById('root')!).render(
  <AppearanceProvider app="fixture" theme={theme}>
    <Application><LanguageProvider>
      <ImportProposalBatch source="fixture" data={data} canReview empty="Empty" onOpen={()=>{}} onSaved={()=>{}} />
    </LanguageProvider></Application>
  </AppearanceProvider>
);

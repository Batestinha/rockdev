import React from 'react';
import {createRoot} from 'react-dom/client';
import {RopedEditor} from '../../../src/RopedEditor.js';
import {LanguageProvider} from '../../../src/language.js';
import {publishPreferences} from '../../../src/workspace-preferences.js';
publishPreferences({language:'en'});
createRoot(document.getElementById('root')!).render(<LanguageProvider><RopedEditor create={{kind:'ROUTE',parentId:'sector'}} onClose={()=>{}} onSaved={()=>{document.body.dataset.saved='true';}}/></LanguageProvider>);

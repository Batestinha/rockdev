import React from 'react';
import {createRoot} from 'react-dom/client';
import {FacilityEditor} from '../../../src/FacilityEditor.js';
import {LanguageProvider} from '../../../src/language.js';
import {publishPreferences} from '../../../src/workspace-preferences.js';
publishPreferences({language:'en'});
createRoot(document.getElementById('root')!).render(<LanguageProvider><FacilityEditor canPublish coordinate={[-9.131015,38.7394837]} onClose={()=>{}} onSaved={id=>{document.body.dataset.saved=id;}}/></LanguageProvider>);

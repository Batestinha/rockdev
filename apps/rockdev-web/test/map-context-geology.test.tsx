import {afterEach,beforeEach,expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {MapContextMenu} from '../src/MapContextMenu.js';
import {LanguageProvider} from '../src/language.js';
import {getPreferences,publishPreferences} from '../src/workspace-preferences.js';
let priorLanguage=getPreferences().language;
beforeEach(()=>{priorLanguage=getPreferences().language;publishPreferences({language:'en'});});
afterEach(()=>publishPreferences({language:priorLanguage}));

it('shows the OGC selected unit and only matching local maps',()=>{
  const html=renderToStaticMarkup(<LanguageProvider><MapContextMenu point={{coordinate:[-9.1,38.4],x:10,y:10}} onClose={()=>{}} actions={[]}
    context={{coordinate:[-9.1,38.4],status:'MAPPED',selectedScale:1_000_000,
      units:[{collectionId:'cgp1m-prt-lneg-en-1m-lithology',featureId:'1',name:'Granite',lithology:'granite',age:'Carboniferous',scale:1_000_000}],
      maps:[{id:'cgp1m',scale:1_000_000,title:'Portugal',sourcePage:'https://example.org/map',revision:'1',legendCount:1}]}}/></LanguageProvider>);
  expect(html).toContain('Granite');
  expect(html).toContain('Matching local maps');
  expect(html).toContain('Portugal');
  expect(html).toContain('1:1,000,000');
  expect(html).not.toContain('1:50,000 sheet image');
});

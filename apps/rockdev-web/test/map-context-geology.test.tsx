import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {MapContextMenu} from '../src/MapContextMenu.js';

it('distinguishes a published 1:50k sheet image from the coarser mapped unit',()=>{
  const html=renderToStaticMarkup(<MapContextMenu point={{coordinate:[-9.1,38.4],x:10,y:10}} onClose={()=>{}} actions={[]}
    geology={{layerId:'lneg-geological-sheets',revision:'1',samples:[{coordinate:[-9.1,38.4],status:'COMPLETE',value:null,
      sheets:[{code:'38-B',title:'Setúbal',year:1994,edition:null,published:true,hasExplanatoryNotes:true,url:'https://example.org/38-B'}]}]}}
    context={{coordinate:[-9.1,38.4],status:'MAPPED',degradedFallback:true,boundaryUncertain:false,
      units:[{unitId:'CGP1M:1',name:'Granite',lithology:'granite',age:'Carboniferous',scaleDenominator:1_000_000,
        sourceId:'lneg-cgp1m',sourceSha256:'a'.repeat(64),boundary:false}]}}/>);
  expect(html).toContain('Granite');
  expect(html).toContain('1:50,000 sheet image');
  expect(html).toContain('No verified 1:50,000 vector unit covers this point');
  expect(html).toContain('1:1,000,000');
});

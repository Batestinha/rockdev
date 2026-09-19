import {expect,it} from 'vitest';
import {renderToStaticMarkup} from 'react-dom/server';
import {MapContextMenu} from '../src/MapContextMenu.js';

it('shows a named mapped unit and clearly labels the degraded scale',()=>{
  const html=renderToStaticMarkup(<MapContextMenu point={{coordinate:[-9.1,38.4],x:10,y:10}} onClose={()=>{}} actions={[]}
    context={{coordinate:[-9.1,38.4],status:'MAPPED',degradedFallback:true,boundaryUncertain:false,
      units:[{unitId:'CGP1M:1',name:'Granite',lithology:'granite',age:'Carboniferous',scaleDenominator:1_000_000,
        sourceId:'lneg-cgp1m',sourceSha256:'a'.repeat(64),boundary:false}]}}/>);
  expect(html).toContain('Granite');
  expect(html).toContain('Degraded fallback');
  expect(html).toContain('1:1,000,000');
});

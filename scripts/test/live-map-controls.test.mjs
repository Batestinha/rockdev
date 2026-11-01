import assert from 'node:assert/strict';
import {test} from 'node:test';
import {openMapControlSection,savedNormalUnderlays} from '../tests/live-map-controls.mjs';

test('live checks open the actual controls and named section before using switches',async()=>{
  const opened=[];
  const group={evaluate:async()=>false,locator:selector=>({click:async()=>opened.push('underlays '+selector)})};
  const controls={evaluate:async()=>false,locator:selector=>selector===':scope > summary'?
    {click:async()=>opened.push('controls '+selector)}:(assert.equal(selector,'[data-map-control-section="environment"]'),group)};
  assert.equal(await openMapControlSection({locator:selector=>(assert.equal(selector,'.rockdev-map-legend'),controls)},'underlays'),group);
  assert.deepEqual(opened,['controls :scope > summary','underlays :scope > summary']);
  await assert.rejects(openMapControlSection({},'retired-imagery'));
});
test('live evidence requires current 2D preferences with all three normal underlays',async()=>{
  const states=[{id:'lneg-rock-types',visible:false,opacity:.65},{id:'lneg-geological-sheets',visible:false,opacity:.65},{id:'ortofotos',visible:true,opacity:1}];
  assert.deepEqual(await savedNormalUnderlays({evaluate:async()=>states}),states);
  for(const value of [null,[],states.slice(1),[...states,{id:'discovery-imagery',visible:true,opacity:1}],states.map(state=>({...state,opacity:2}))])
    await assert.rejects(savedNormalUnderlays({evaluate:async()=>value}));
});

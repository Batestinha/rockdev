import assert from 'node:assert/strict';
import test from 'node:test';
import {waitForEmbeddedDrawpile} from './drawpile-browser-acceptance.mjs';

test('embedded readiness uses read-only geometry checks, never iframe input',async()=>{
  const calls=[];
  const frame={url:()=> 'https://rockdevdraw.topomare.de/drawpile/',evaluate:async()=>true,
    locator:()=>({first:()=>({waitFor:async()=>calls.push('native-canvas-visible')})})};
  const handle={waitForElementState:async(state,options)=>{assert.equal(state,'stable');assert.equal(options.timeout,15000);calls.push('geometry-stable');},
    contentFrame:async()=>frame};
  const canvas={waitFor:async()=>calls.push('iframe-ready'),elementHandle:async()=>handle,
    click:()=>{throw Error('Even a trial click can paint through a cross-origin Firefox iframe');}};
  const modal={waitFor:async()=>calls.push('modal-visible'),locator:()=>canvas};
  const page={locator:()=>modal,evaluate:async()=>true};
  assert.equal(await waitForEmbeddedDrawpile(page,{assertNoPopups:()=>calls.push('no-popups')}),frame);
  assert.deepEqual(calls,['modal-visible','iframe-ready','geometry-stable','no-popups','native-canvas-visible']);
});

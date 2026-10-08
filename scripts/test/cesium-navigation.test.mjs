import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertNavigationBudget} from '../tests/browser-map-pan.mjs';

test('live pan and rotation performance gates reject measured regressions',()=>{
  for(const gesture of ['pan','rotation']){
    const responsive={gesture,medianFrameMs:16.7,p95FrameMs:33.4,longestFrameMs:80,p95InputToFrameMs:60};
    assert.doesNotThrow(()=>assertNavigationBudget(responsive));
    for(const delay of [{medianFrameMs:33.4},{p95FrameMs:66.8},{longestFrameMs:251}])
      assert.throws(()=>assertNavigationBudget({...responsive,...delay}),/Navigation frame budget exceeded/u);
    assert.throws(()=>assertNavigationBudget({gesture}),/Navigation frame budget exceeded/u);
    assert.throws(()=>assertNavigationBudget({...responsive,p95InputToFrameMs:101}),/input response budget/u);
    assert.throws(()=>assertNavigationBudget({...responsive,p95InputToFrameMs:undefined}),/input response budget/u);
  }
});

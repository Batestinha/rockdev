import assert from 'node:assert/strict';
import {test} from 'node:test';
import {assertNavigationBudget,summarizePointerResponses,summarizeDispatchedResponses} from '../tests/browser-map-pan.mjs';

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
test('native dispatch latency retains pre-delivery queuing and rejects missing/reordered movement',()=>{
  const sent=Array.from({length:135},(_,i)=>({x:i,y:10,epochMs:1000+i*17}));
  const responses=sent.map(({x,y,epochMs})=>({kind:'pointermove',x,y,frameEpochMs:epochMs+160,totalMs:10,deliveryMs:0,frameMs:10}));
  const result={...summarizePointerResponses(responses),...summarizeDispatchedResponses(responses,sent),medianFrameMs:16,p95FrameMs:32,longestFrameMs:80};
  assert.equal(result.p95InputToFrameMs,10);assert.equal(result.p95DispatchToFrameMs,160);
  assert.throws(()=>assertNavigationBudget(result),/native dispatch response budget/u);
  assert.throws(()=>summarizeDispatchedResponses(responses.slice(1),sent),/Every dispatched/u);
  assert.throws(()=>summarizeDispatchedResponses(responses.toReversed(),sent),/movement order/u);
});
test('button dwell is diagnostic, while every movement retains full event-delivery latency',()=>{
  const moves=Array.from({length:135},()=>({kind:'pointermove',totalMs:40,deliveryMs:25,frameMs:15}));
  const downs=Array.from({length:3},()=>({kind:'pointerdown',totalMs:550,deliveryMs:10,frameMs:540}));
  const result=summarizePointerResponses([...downs,...moves]);
  assert.equal(result.inputSamples,135);assert.equal(result.p95InputToFrameMs,40);
  assert.equal(result.p95GestureStartToFrameMs,550);assert.equal(result.p95EventDeliveryMs,25);
  assert.equal(result.longInputs[0].kind,'pointerdown');
  const slow=summarizePointerResponses([...downs,...moves.map(value=>({...value,totalMs:105,deliveryMs:90}))]);
  assert.equal(slow.p95InputToFrameMs,105);assert.equal(slow.p95EventToFrameMs,15);
  assert.throws(()=>assertNavigationBudget({...slow,medianFrameMs:16,p95FrameMs:32,longestFrameMs:100}),/input response budget/u);
});

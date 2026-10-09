import assert from 'node:assert/strict';
import test from 'node:test';
import {chromiumPointerActions} from '../tests/chromium-pointer-actions.mjs';

test('Chromium canvas input uses native events without renderer-side drag probes',async()=>{
  const calls=[];let detached=0;
  const page={context:()=>({newCDPSession:async()=>({send:async(method,event)=>calls.push({method,...event}),detach:async()=>detached++})})};
  const pointer=await chromiumPointerActions(page);
  for(const button of ['left','middle']){
    await pointer.move(10,20);await pointer.down({button});await pointer.move(25,30);await pointer.up();
  }
  await pointer.dispose();await pointer.dispose();
  assert.equal(detached,1);assert.equal(pointer.kind,'chromium-native-60hz-v1');
  assert(calls.every(c=>c.method==='Input.dispatchMouseEvent'&&c.timestamp>1e9));
  assert.deepEqual(calls.map(c=>[c.type,c.button,c.buttons]),[
    ['mouseMoved','none',0],['mousePressed','left',1],['mouseMoved','left',1],['mouseReleased','left',0],
    ['mouseMoved','none',0],['mousePressed','middle',4],['mouseMoved','middle',4],['mouseReleased','middle',0],
  ]);
  assert.deepEqual(calls.filter(c=>c.type==='mouseMoved').map(c=>[c.x,c.y]),[[10,20],[25,30],[10,20],[25,30]]);
});
test('Chromium native pointer releases owned buttons and detaches after a dispatch failure',async()=>{
  let released=0,detached=0;
  const page={context:()=>({newCDPSession:async()=>({send:async(_method,event)=>{
    if(event.type==='mousePressed')throw Error('native failure');if(event.type==='mouseReleased')released++;
  },detach:async()=>detached++})})};
  const pointer=await chromiumPointerActions(page);
  await assert.rejects(pointer.down({button:'left'}),/native failure/);await pointer.dispose();
  assert.equal(released,1);assert.equal(detached,1);
});
test('native Shift-left gestures carry the modifier through press, movement and release',async()=>{
  const events=[],page={context:()=>({newCDPSession:async()=>({send:async(_method,event)=>events.push(event),detach:async()=>{}})})};
  const pointer=await chromiumPointerActions(page,{shiftKey:true});
  await pointer.move(20,20);await pointer.down({button:'left'});await pointer.move(30,35);await pointer.up();await pointer.dispose();
  assert(events.every(event=>event.modifiers===8));
  assert.deepEqual(events.map(event=>event.buttons),[0,1,1,0]);
});

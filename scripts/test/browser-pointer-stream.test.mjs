import assert from 'node:assert/strict';
import test from 'node:test';
import {dispatchPointerStream} from '../tests/browser-pointer-stream.mjs';

test('slow acknowledgements do not throttle physical input and all are awaited',async()=>{
  let time=0;const sent=[],acks=[];
  const run=dispatchPointerStream((x,y)=>{sent.push({x,y,time});return new Promise(resolve=>acks.push(resolve));},
    [[1,2],[3,4],[5,6]],{intervalMs:17,now:()=>time,sleep:async delay=>{time+=delay;}});
  let completed=false;run.then(()=>{completed=true;});
  for(let i=0;i<12;i++)await Promise.resolve();
  assert.deepEqual(sent,[{x:1,y:2,time:17},{x:3,y:4,time:34},{x:5,y:6,time:51}]);
  assert.equal(completed,false);time=200;acks.forEach(resolve=>resolve());
  const result=await run;assert.deepEqual(result.lateness,[0,0,0]);
  assert.equal(result.acknowledgements.length,3);assert.equal(completed,true);
});
test('a failed input is retained while other in-flight inputs are drained',async()=>{
  let time=0,finish;const failure=new Error('native input failed');
  const run=dispatchPointerStream(x=>x===1?Promise.reject(failure):new Promise(resolve=>{finish=resolve;}),[[1,0],[2,0]],
    {now:()=>time,sleep:async delay=>{time+=delay;}});
  const rejected=assert.rejects(run,error=>error===failure);
  for(let i=0;i<12;i++)await Promise.resolve();finish();await rejected;
});

import {test} from 'node:test';
import assert from 'node:assert/strict';
import {summarizeFirefoxProfile} from '../tests/firefox-cpu-profile.mjs';

test('Firefox profile exports aggregate code timings, not page URLs or marker payloads',()=>{
  const profile={meta:{version:33,interval:1,startTime:1000,categories:[{name:'JavaScript'}]},pages:[{url:'secret-page'}],threads:[{
    name:'GeckoMain',processType:'tab',samples:{schema:{stack:0,time:1},data:[[1,1],[1,2],[0,3]]},
    stackTable:{schema:{frame:0,prefix:1},data:[[0,null],[1,0]]},
    frameTable:{schema:{location:0,category:1},data:[[0,0],[1,0]]},
    stringTable:['outer (https://private.example/path?key=secret-url)','inner (https://rockdev.topomare.de/assets/map.js:1:20)'],
    markers:{schema:{startTime:0,endTime:1,data:2},data:[[1,4,{type:'GC',url:'secret-marker'}],[null,999,{type:'GC'}]]},
  }]};
  const result=summarizeFirefoxProfile(profile),json=JSON.stringify(result);
  assert(!/secret-|private\.example|https:/u.test(json));
  assert.deepEqual(result.threads[0].self[0],{name:'inner (map.js:1:20)',samples:2});
  assert.equal(result.threads[0].inclusive[0].samples,3);
  assert.deepEqual(result.threads[0].markers,[{type:'GC',count:2,totalMs:3,maxMs:3}]);
  const filtered=summarizeFirefoxProfile(profile,[{startEpochMs:1003,endEpochMs:1004}]);
  assert.equal(filtered.threads[0].selectedSamples,1);
  assert.deepEqual(filtered.threads[0].self,[{name:'outer ([URL])',samples:1}]);
});

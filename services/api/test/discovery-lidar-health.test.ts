import {describe,expect,it} from 'vitest';
import {canaryRecall,canaryVerdict,pipelineAlerts,CANARY_NEGATIVE_CEILING,type CanaryRun,type PipelineFacts} from '../src/rockdev/discovery-lidar-health.js';

const run=(over:Partial<CanaryRun>):CanaryRun=>({scannerRevision:'r2',jobId:'j',finishedAt:'2026-11-08T00:00:00.000Z',candidates:10,matched:5,known:10,recall:.5,...over});

describe('canary recall',()=>{
  it('matches each detection to at most one known boulder, nearest first, within reach plus the stated uncertainty',()=>{
    const known=[{placeId:'a',x:0,y:0,uncertaintyMetres:0},{placeId:'b',x:3,y:0,uncertaintyMetres:0},{placeId:'c',x:100,y:0,uncertaintyMetres:10}];
    // One candidate between a and b, one 14 m from c (inside 5 m + 10 m).
    const result=canaryRecall(known,[{x:1,y:0},{x:114,y:0}]);
    expect(result).toEqual({known:3,matched:2,recall:2/3,missedPlaceIds:['b']});
  });
  it('reports no recall for a cell without known boulders',()=>{
    expect(canaryRecall([],[{x:0,y:0}])).toEqual({known:0,matched:0,recall:null,missedPlaceIds:[]});
  });
});

describe('canary verdict',()=>{
  it('fails a revision that finds none of the known boulders, or loses recall',()=>{
    expect(canaryVerdict('KNOWN_BOULDERS',run({matched:0,recall:0,candidates:0}),undefined)).toEqual({verdict:'FAIL',reason:'NO_KNOWN_BOULDER_FOUND'});
    expect(canaryVerdict('KNOWN_BOULDERS',run({recall:.5}),run({scannerRevision:'r1',recall:.7}))).toEqual({verdict:'FAIL',reason:'RECALL_DROPPED'});
    expect(canaryVerdict('KNOWN_BOULDERS',run({recall:.65}),run({scannerRevision:'r1',recall:.7}))).toEqual({verdict:'PASS',reason:null});
    expect(canaryVerdict('KNOWN_BOULDERS',undefined,run({}))).toEqual({verdict:'NOT_RUN',reason:'NOT_SCANNED_BY_CURRENT_REVISION'});
  });
  it('fails a cell without climbing boulders only when a revision floods it',()=>{
    expect(canaryVerdict('NEGATIVE',run({known:0,matched:0,recall:null,candidates:CANARY_NEGATIVE_CEILING}),undefined).verdict).toBe('PASS');
    expect(canaryVerdict('NEGATIVE',run({known:0,matched:0,recall:null,candidates:CANARY_NEGATIVE_CEILING+1}),undefined).verdict).toBe('FAIL');
  });
});

describe('pipeline alerts',()=>{
  const now=new Date('2026-11-08T12:00:00.000Z');
  const facts=(over:Partial<PipelineFacts>):PipelineFacts=>({queuePaused:false,queueChangedAt:'2026-11-08T11:00:00.000Z',pendingCells:0,readyBatches:0,
    scannerRevision:'r2',lastScanAt:'2026-11-08T11:00:00.000Z',runningScans:0,queuedScans:0,recentScanCandidates:[3,4,5],...over});
  it('raises a paused queue with waiting cells only once it has been paused for a day',()=>{
    expect(pipelineAlerts(facts({queuePaused:true,pendingCells:10}),now)).toEqual([]);
    expect(pipelineAlerts(facts({queuePaused:true,pendingCells:10,queueChangedAt:'2026-10-14T13:57:00.000Z'}),now).map(a=>a.code)).toEqual(['QUEUE_PAUSED']);
  });
  it('raises waiting work with no scan for a day, scans that find nothing, a missing revision and failed canaries',()=>{
    expect(pipelineAlerts(facts({pendingCells:5,lastScanAt:'2026-10-14T04:32:00.000Z'}),now).map(a=>a.code)).toEqual(['NO_RECENT_SCAN']);
    expect(pipelineAlerts(facts({pendingCells:5,lastScanAt:'2026-10-14T04:32:00.000Z',runningScans:1}),now)).toEqual([]);
    expect(pipelineAlerts(facts({recentScanCandidates:[0,0,0,0,0]}),now).map(a=>a.code)).toEqual(['SCANS_FIND_NOTHING']);
    expect(pipelineAlerts(facts({scannerRevision:null}),now,2).map(a=>a.code)).toEqual(['NO_SCANNER_REVISION','CANARY_FAILED']);
  });
});

import {describe,expect,it} from 'vitest';
import {canaryRecall,canaryVerdict,learningBlockers,pipelineAlerts,CANARY_NEGATIVE_CEILING,type CanaryRun,type PipelineFacts} from '../src/rockdev/discovery-lidar-health.js';

const run=(over:Partial<CanaryRun>):CanaryRun=>({scannerRevision:'r2',jobId:'j',finishedAt:'2026-11-08T00:00:00.000Z',candidates:10,matched:5,known:10,recall:.5,assessedShare:1,assessedKnown:10,...over});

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
  it('fails below half of the known boulders found, and says when the scan never assessed most of them',()=>{
    // The 2026-11-09 canary: 1 of 17 found, none of them inside the 18 % of the cell the scan assessed.
    expect(canaryVerdict('KNOWN_BOULDERS',run({known:17,matched:1,recall:1/17,assessedShare:.18,assessedKnown:0}),undefined)).toEqual({verdict:'FAIL',reason:'NOT_ASSESSED'});
    expect(canaryVerdict('KNOWN_BOULDERS',run({known:17,matched:1,recall:1/17,assessedKnown:17}),undefined)).toEqual({verdict:'FAIL',reason:'LOW_RECALL'});
    expect(canaryVerdict('KNOWN_BOULDERS',run({known:10,matched:4,recall:.4,assessedKnown:9}),undefined)).toEqual({verdict:'FAIL',reason:'LOW_RECALL'});
    expect(canaryVerdict('KNOWN_BOULDERS',run({known:10,matched:5,recall:.5,assessedKnown:5}),undefined)).toEqual({verdict:'PASS',reason:null});
    // Older scans recorded no coverage; recall alone decides.
    expect(canaryVerdict('KNOWN_BOULDERS',run({assessedShare:null,assessedKnown:null}),undefined)).toEqual({verdict:'PASS',reason:null});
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

describe('learning blockers',()=>{
  it('names every threshold the point ranker still misses',()=>{
    const none={positiveObjects:0,negativeObjects:0,geographicAreas:0};
    expect(learningBlockers({TRAIN:{positiveObjects:120,negativeObjects:0,geographicAreas:2},VALIDATION:{positiveObjects:41,negativeObjects:0,geographicAreas:1},TEST:none}))
      .toEqual([{partition:'TRAIN',measure:'NEGATIVES',have:0,need:50},{partition:'TRAIN',measure:'AREAS',have:2,need:3},
        {partition:'VALIDATION',measure:'NEGATIVES',have:0,need:10},{partition:'VALIDATION',measure:'AREAS',have:1,need:2},
        {partition:'TEST',measure:'POSITIVES',have:0,need:10},{partition:'TEST',measure:'NEGATIVES',have:0,need:10},{partition:'TEST',measure:'AREAS',have:0,need:2}]);
    expect(learningBlockers({TRAIN:{positiveObjects:50,negativeObjects:50,geographicAreas:3},VALIDATION:{positiveObjects:10,negativeObjects:10,geographicAreas:2},
      TEST:{positiveObjects:10,negativeObjects:10,geographicAreas:2}})).toEqual([]);
  });
});

import {describe,expect,it} from 'vitest';
import {DiscoveryStatusSchema} from '../src/rockdev-discovery.js';

const learning=(modality:'LIDAR'|'VISUAL')=>({modality,paused:false,positives:0,negatives:0,trainingAreas:0,
  changedExamples:0,ready:false,classes:['BOULDER','LOW_CLIFF'].map(kind=>({kind,positives:0,negatives:0,trainingAreas:0,ready:false})),
  activeModel:null,lastTrainingAt:null,pendingJobs:0,message:'Collecting evidence'});
const status=(modalities:('LIDAR'|'VISUAL')[])=>({schemaVersion:5,contract:'topomare.rockdev.discovery-status.v5',
  kinds:['BOULDER','CLIFF_TO_APRON','LOW_CLIFF'],sources:[],queued:0,completed:0,failed:0,candidateCount:0,excludedCount:0,
  learning:modalities.map(learning),geology:{sources:0,units:0,policy:'UNSUITABLE_ONLY_VETO'}});

describe('discovery status',()=>{
  it('accepts the LiDAR-only learning status returned after visual scanning retirement',()=>{
    expect(DiscoveryStatusSchema.safeParse(status(['LIDAR'])).success).toBe(true);
    expect(DiscoveryStatusSchema.safeParse(status(['LIDAR','VISUAL'])).success).toBe(true);
    expect(DiscoveryStatusSchema.safeParse(status(['VISUAL'])).success).toBe(false);
    expect(DiscoveryStatusSchema.safeParse(status(['LIDAR','LIDAR'])).success).toBe(false);
  });
});

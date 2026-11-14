import {describe,it,expect} from 'vitest';
import {DiscoveryLearningEvidenceV1Schema} from '../src/rockdev-discovery-learning-evidence.js';
describe('learning evidence after the boulder class migration',()=>{
 it('accepts the one current class and rejects empty or obsolete class sets',()=>{
   const partition={positiveObjects:0,negativeObjects:0,geographicAreas:0};
   const current={kind:'BOULDER',ready:false,partitions:{TRAIN:partition,VALIDATION:partition,TEST:partition}};
   const evidence={schemaVersion:1,contract:'topomare.rockdev.discovery-learning-evidence.v1',generatedAt:'2026-11-14T12:00:00Z',modality:'LIDAR',
     requirements:{positiveObjects:50,negativeObjects:50,trainingAreas:3},classes:[current],delivery:{APPLIED:0,WAITING_SOURCE:0,NEAR_CANDIDATE:0,HELD_OUT:0,UNUSABLE:0}};
   expect(DiscoveryLearningEvidenceV1Schema.safeParse(evidence).success).toBe(true);
   expect(DiscoveryLearningEvidenceV1Schema.safeParse({...evidence,classes:[]}).success).toBe(false);
   expect(DiscoveryLearningEvidenceV1Schema.safeParse({...evidence,classes:[current,{...current,kind:'LOW_CLIFF'}]}).success).toBe(false);
 });
});

import {describe,it,expect} from 'vitest';
import {randomUUID} from 'node:crypto';
import {RockdevOfflineProblemV2Schema} from '../src/rockdev-offline.js';

/** Found live 2026-11-20: every national offline workspace download answered 400 invalid_request, because 1,697 of 1,764
 * active topo lines (most imported since 2026-11-03) have no description ('') and 21 a blank name, while the manifest's
 * problem schema demanded at least one character. A problem may have neither; a blank name is projected as null. */
const problem=(over:Record<string,unknown>={})=>({problemId:randomUUID(),sourceFeatureId:randomUUID(),boulderId:randomUUID(),
  sourceBoulderFeatureId:randomUUID(),projectId:'rockdev-project',projectionId:randomUUID(),stableCode:'R001',name:'Aresta',
  description:'',metadataRevision:1,characteristics:[],...over});

describe('offline problems without a description or a name',()=>{
  it('accepts a problem with no description, as most imported topo lines have',()=>{
    expect(RockdevOfflineProblemV2Schema.parse(problem()).description).toBe('');
    expect(RockdevOfflineProblemV2Schema.parse(problem({description:'Start sitting'})).description).toBe('Start sitting');
  });
  it('accepts no name as null, and still bounds both fields',()=>{
    expect(RockdevOfflineProblemV2Schema.parse(problem({name:null})).name).toBeNull();
    expect(RockdevOfflineProblemV2Schema.safeParse(problem({name:'  '})).success).toBe(false); // the projection sends null instead
    expect(RockdevOfflineProblemV2Schema.safeParse(problem({description:'x'.repeat(10_001)})).success).toBe(false);
    expect(RockdevOfflineProblemV2Schema.safeParse(problem({name:'x'.repeat(241)})).success).toBe(false);
  });
});

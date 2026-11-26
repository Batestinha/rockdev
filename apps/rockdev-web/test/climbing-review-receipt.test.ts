import {randomUUID} from 'node:crypto';
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {ropedCreationRecord} from '@topomare/rockexplorer/climbing/roped-command';
import {apiRequest,platformRequest} from '@topomare/rockdev-web-ui';
import {canAcceptReview,saveClimbingBatch} from '../src/climbing-record-api.js';

vi.mock('@topomare/rockdev-web-ui',()=>({apiRequest:vi.fn(),platformRequest:vi.fn()}));
const route={...ropedCreationRecord('route','ROUTE','cliff','Route'),revision:4};
const cliff={...ropedCreationRecord('cliff','CLIFF','sector','Cliff'),revision:2};
const review={mutationId:randomUUID(),commands:[{operation:'ACCEPT_REVIEW' as const,id:route.id,expectedRevision:3}]};
const answer=(records:unknown[])=>vi.mocked(apiRequest).mockResolvedValueOnce(Response.json({records,sequence:'10',replayed:false}));
describe('canonical review',()=>{
  beforeEach(()=>vi.clearAllMocks());
  it('accepts the owner receipt including ancestors',async()=>{
    answer([cliff,route]);
    expect((await saveClimbingBatch(review)).records.map(r=>r.id)).toEqual(['cliff','route']);
  });
  it('requires the requested, advanced, accepted revision exactly once',async()=>{
    for(const records of [[cliff],[route,route],[{...route,revision:3}],[{...route,review:'PENDING'}]]){
      answer(records);
      await expect(saveClimbingBatch(review)).rejects.toThrow('receipt');
    }
    answer([cliff,route]);
    await expect(saveClimbingBatch({mutationId:randomUUID(),commands:[{operation:'EDIT',id:route.id,expectedRevision:3,patch:{name:'Revised'},reset:[]}]})).rejects.toThrow('receipt');
  });
  it('binds the separate submit grant to the current RockDev session',async()=>{
    const actor=randomUUID(),signal=new AbortController().signal;
    for(const [actorId,canAccept,expected] of [[actor,true,true],[actor,false,false],[randomUUID(),true,false]] as const){
      vi.mocked(platformRequest).mockResolvedValueOnce(Response.json({actorId,canAccept}));
      expect(await canAcceptReview(actor,signal)).toBe(expected);
    }
  });
});

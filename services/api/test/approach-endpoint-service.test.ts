import {describe,it,expect,vi} from 'vitest';
import type {PoolClient} from 'pg';
import type {ApproachRecordV3} from '@topomare/rockdev-contracts';
import {bindApproachSectors} from '../src/rockdev/approach-endpoint-service.js';
const sector={id:'sector',geometry_revision:'2',footprint:{type:'Polygon',coordinates:[[[-9,38],[-8.99,38],[-8.99,38.01],[-9,38.01],[-9,38]]]}};
const db={query:vi.fn(async()=>({rows:[sector]}))} as unknown as Pick<PoolClient,'query'>;
const record=(point:[number,number])=>({paths:[{pathId:'path',coordinates:[[-9.001,38],point]}],owners:[{pathId:'path',sectorId:'sector'}]}) as unknown as ApproachRecordV3;
describe('sector endpoint validation',()=>{
 it('binds an interior endpoint to its actual sector revision',async()=>{
  const result=await bindApproachSectors(db,record([-8.995,38.005]));
  expect(result.paths[0]!.sectorBindings).toEqual([{sectorId:'sector',geometryRevision:2,coordinate:[-8.995,38.005],status:'BOUND'}]);
 });
 it('still rejects a new endpoint outside the sector and leaves legacy reads visible for repair',async()=>{
  await expect(bindApproachSectors(db,record([-9.002,38.005]))).rejects.toThrow('inside its owning sector');
  expect((await bindApproachSectors(db,record([-9.002,38.005]),undefined,true)).paths[0]!.sectorBindings?.[0]?.status).toBe('NEEDS_REVIEW');
 });
});

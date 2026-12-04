import {describe,it,expect,vi} from 'vitest';
import type {Pool} from 'pg';
import {CreationSnapshotSchema,applyOpportunityBackfill} from '../src/rockdev/opportunity-backfill.js';
const record={id:'11111111-1111-4111-8111-111111111111',revision:1,kind:'BOULDER',name:'Creation',description:'',parentId:null,
  stage:'DEVELOPMENT_STARTED',visibility:'PUBLIC',generated:false,spatial:{point:{type:'Point',coordinates:[-9,38]},footprint:null,
  horizontalUncertaintyMetres:null,precision:'UNKNOWN',evidenceIds:[]},sources:[],characteristics:[],media:[],establishment:[],grade:null,
  sectorIds:[],sectorId:null,parkingId:null,segmentIds:[],line:null};
const entry={record,createdAt:'2026-11-06T00:00:00Z',sequence:'1',originalSha256:'a'.repeat(64)};
const snapshot={contract:'rockexplorer.discovery-creations.v1',before:'2026-11-14T20:06:44Z',through:'100',examined:1,entries:[entry]};
describe('opportunity backfill admission',()=>{
  it('rejects duplicate, future, archived and unlocated creation evidence',()=>{
    expect(CreationSnapshotSchema.safeParse(snapshot).success).toBe(true);
    const invalid=[{...snapshot,entries:[entry,entry]},
      {...snapshot,entries:[{...entry,createdAt:'2026-11-15T00:00:00Z'}]},
      {...snapshot,entries:[{...entry,sequence:'101'}]},
      {...snapshot,entries:[{...entry,record:{...record,stage:'ARCHIVED'}}]},
      {...snapshot,entries:[{...entry,record:{...record,spatial:{...record.spatial,point:null}}}]}];
    for(const value of invalid)expect(CreationSnapshotSchema.safeParse(value).success).toBe(false);
  });
  it('refuses an unreviewed or changed plan before opening a write transaction',async()=>{
    const connect=vi.fn();
    await expect(applyOpportunityBackfill({connect} as unknown as Pool,CreationSnapshotSchema.parse(snapshot),
      {contract:'rockdev.opportunity-backfill-plan.v1',snapshotSha256:'a'.repeat(64),matches:[],places:0,opportunities:0,planSha256:'reviewed'},'different')).rejects.toThrow('plan changed');
    expect(connect).not.toHaveBeenCalled();
  });
});

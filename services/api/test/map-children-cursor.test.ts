import {describe,expect,it} from 'vitest';
import {RockdevMapChildrenQuerySchema} from '@topomare/rockdev-contracts';
import {mapChildrenCursor,nextMapChildrenCursor} from '../src/rockdev/map-children-cursor.js';
const id='10000000-0000-4000-8000-000000000001';
describe('bounded hierarchy pages',()=>{
  it('supports roots and binds keyset cursors to parent, viewport and archive policy',()=>{
    const root=RockdevMapChildrenQuerySchema.parse({}),cursor=nextMapChildrenCursor(root,{kind:'C',id});
    expect(mapChildrenCursor({...root,cursor})).toMatchObject({kind:'C',id});
    for(const changed of [{parentPlaceId:id},{includeArchived:true},{west:-9,south:38,east:-8,north:39}])
      expect(()=>mapChildrenCursor({...root,...changed,cursor})).toThrow();
    expect(mapChildrenCursor({...root,limit:50,cursor})).toMatchObject({id});
  });
  it('rejects malformed cursors, oversized pages, incomplete or unbounded viewports',()=>{
    expect(()=>mapChildrenCursor({...RockdevMapChildrenQuerySchema.parse({}),cursor:'invalid'})).toThrow();
    for(const value of [{limit:501},{west:-9},{west:-180,south:-90,east:180,north:90},{west:-8,east:-9,south:38,north:39}])
      expect(RockdevMapChildrenQuerySchema.safeParse(value).success).toBe(false);
  });
});

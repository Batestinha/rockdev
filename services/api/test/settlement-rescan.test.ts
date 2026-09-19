import {expect,it,vi} from 'vitest';
import {queueSettlementRescan} from '../src/rockdev/settlement-rescan.js';

it('re-registers a source once per active settlement snapshot and retains its source binding',async()=>{
  const source={sourceId:'source',sourceVersion:'1',nativeCrs:'EPSG:3763',assets:[]};
  const query=vi.fn(async(sql:string)=>sql.includes('WITH target')?{rows:[{source_sha256:'a'.repeat(64),
    manifest:source,modality:'LIDAR',territory:'MAINLAND',geography:{type:'Polygon',coordinates:[]},priority:5,snapshot_id:'osm-v2'}]}:
    sql.includes('pg_try_advisory_xact_lock')?{rows:[{locked:true}]}:
    sql.includes('FROM rockdev.geographic_search_snapshots WHERE active LIMIT 1')?{rows:[{snapshot_id:'osm-v2'}]}:
    sql.includes('SELECT id FROM rockdev.discovery_jobs')?{rows:[{id:'old-scan'}]}:{rows:[]});
  const register=vi.fn(async()=>({queued:1}));
  expect(await queueSettlementRescan({query} as never,register)).toBe(true);
  expect(register).toHaveBeenCalledWith({source,modality:'LIDAR',territory:'MAINLAND',geography:{type:'Polygon',coordinates:[]},priority:5});
  expect(query.mock.calls.some(([sql])=>sql.includes('discovery_settlement_rescans'))).toBe(true);
  expect(query.mock.calls.some(([sql])=>sql.includes('SUPERSEDED_SETTLEMENT_MASK'))).toBe(true);
  expect(query.mock.calls.some(([sql])=>sql.includes('previous.snapshot_id<>snapshot.snapshot_id'))).toBe(true);
});

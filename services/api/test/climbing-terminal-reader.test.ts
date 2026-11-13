import {describe,it,expect,vi} from 'vitest';
import {readFileSync} from 'node:fs';
import type {PoolClient} from 'pg';
import {ApproachRecordV3Schema} from '@topomare/rockdev-contracts';
import type {ClimbingReplica} from '@topomare/rockexplorer/climbing/replica';
import {facilityCreationRecord} from '@topomare/rockexplorer/climbing/facility-command';
import {applyClimbingReplica} from '../src/rockdev/climbing-cache.js';
import {ownerFixture} from './climbing-owner-fixture.js';

function fixture(){
  return ownerFixture('approach:reader','Approach reader fixture',{
    kind:'APPROACH',parentId:'area:reader',visibility:'PUBLIC',sectorId:'sector:reader',parkingId:'parking:reader',
    segmentIds:['segment:authored','segment:adopted','segment:extension'],
    approachTerminal:{outcome:'EXTENDED',start:{segment:0,at:[-9,38]},cut:{segment:1,at:[-8.999,38]},
      extensionId:'segment:extension',adoptedIds:['segment:adopted'],
      adoptedJoins:[{segment:0,nextSegment:1,at:[-8.9995,38]}],
      route:'FREE',gapMetres:8,outlineSha256:'a'.repeat(64)},
  });
}

describe('approach terminal reader compatibility',()=>{
  it('advances past a public facility whose physical access and operating status are unknown',async()=>{
    const record=facilityCreationRecord('facility:unverified','Unverified venue');
    const query=vi.fn(async(_sql:string,_values?:unknown[])=>({rowCount:1,rows:[]}));
    expect(record.facility).toMatchObject({access:'UNKNOWN',status:'UNKNOWN'});
    await applyClimbingReplica({query} as unknown as PoolClient,'10',{
      consumer:'rockdev-cache',through:'11',hasMore:false,
      entries:[{id:record.id,revision:record.revision,available:true,aliases:[],record}],
    });
    const insert=query.mock.calls.find(([sql])=>sql.includes('INSERT INTO rockdev.climbing_cache'));
    expect(JSON.parse(String(insert![1]![4]))).toMatchObject({visibility:'PUBLIC',facility:record.facility});
    expect(query.mock.calls.at(-1)?.[1]).toEqual(['10','11',false]);
  });

  it('accepts the core projected start, adopted join and cut extension through the editor access contract',()=>{
    const fixture=JSON.parse(readFileSync(new URL('./fixtures/reader-terminal-fixture.json',import.meta.url),'utf8'));
    const approach=ApproachRecordV3Schema.parse(fixture.access.approaches[0]);
    expect(approach.paths[0]?.terminal).toEqual(fixture.terminal);
    expect(approach.paths[0]?.presentedCoordinates).toEqual(fixture.access.approaches[0].paths[0].presentedCoordinates);
  });

  it('preserves owner start and adopted joins through the editor client',async()=>{
    const owner=fixture(),record=await owner.client.record('original-human-credential',owner.record.id);
    expect(record.approachTerminal).toEqual(owner.record.approachTerminal);
    expect(record.segmentIds).toEqual(owner.record.segmentIds);
    expect(owner.writes).toBe(0);
  });

  it('accepts public replica terminals before advancing the cache cursor',async()=>{
    const {record}=fixture(),query=vi.fn(async(_sql:string,_values?:unknown[])=>({rowCount:1,rows:[]}));
    const page:ClimbingReplica={consumer:'rockdev-cache',through:'11',hasMore:false,
      entries:[{id:record.id,revision:record.revision,available:true,aliases:[record.id],record}]};
    await applyClimbingReplica({query} as unknown as PoolClient,'10',page);
    const insert=query.mock.calls.find(([sql])=>sql.includes('INSERT INTO rockdev.climbing_cache'));
    expect(insert).toBeDefined();
    expect(JSON.parse(String(insert![1]![4])).approachTerminal).toEqual(record.approachTerminal);
    expect(query.mock.calls.at(-1)?.[1]).toEqual(['10','11',false]);
  });

  it('rejects a start on the generated extension before touching cache data or cursor',async()=>{
    const {record}=fixture(),query=vi.fn(),bad={...record,
      approachTerminal:{...record.approachTerminal!,start:{segment:2,at:[-9,38] as [number,number]}}};
    const page:ClimbingReplica={consumer:'rockdev-cache',through:'11',hasMore:false,
      entries:[{id:record.id,revision:record.revision,available:true,aliases:[record.id],record:bad}]};
    await expect(applyClimbingReplica({query} as unknown as PoolClient,'10',page)).rejects.toThrow();
    expect(query).not.toHaveBeenCalled();
  });
});

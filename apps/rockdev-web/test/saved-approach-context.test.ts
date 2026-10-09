import {describe,expect,it} from 'vitest';
import type {NationalMapPackManifest} from '@topomare/rockdev-contracts';
import type {RockdevOfflineWorkspace} from '../src/offline-storage.js';
import {verifySavedApproachContext} from '../src/saved-approach-context.js';

const actorId='00000000-0000-4000-8000-000000000001';
const sectorId='00000000-0000-4000-8000-000000000002';
const manifest=(schemaVersion:9|10|11)=>({schemaVersion,plan:{savedSectorContext:{
  workspaceContract:schemaVersion===9?'topomare.rockdev.offline.v13':'topomare.rockdev.offline.v14',sectorIds:[sectorId]},
  approachNetworks:[]}}) as unknown as NationalMapPackManifest;
const workspace=(schemaVersion:13|14)=>({schemaVersion,snapshot:{accountId:actorId},
  placeHierarchy:{places:[{kind:'SECTOR',placeId:sectorId}]},
  access:{approaches:[],ownerContext:[]}}) as unknown as RockdevOfflineWorkspace;

describe('saved approach map-pack context',()=>{
  it('keeps v9 tied to the historical entry-based workspace',()=>{
    expect(()=>verifySavedApproachContext(manifest(9),actorId,workspace(13))).not.toThrow();
    expect(()=>verifySavedApproachContext(manifest(9),actorId,workspace(14))).toThrow(/Refresh and unlock/);
  });

  it('requires the entry-free workspace for v10',()=>{
    expect(()=>verifySavedApproachContext(manifest(10),actorId,workspace(14))).not.toThrow();
    expect(()=>verifySavedApproachContext(manifest(10),actorId,workspace(13))).toThrow(/Refresh and unlock/);
  });
  it('preserves saved Sector ownership checks in v11',()=>{
    expect(()=>verifySavedApproachContext(manifest(11),actorId,workspace(14))).not.toThrow();
    expect(()=>verifySavedApproachContext(manifest(11),actorId,workspace(13))).toThrow(/Refresh and unlock/);
    expect(()=>verifySavedApproachContext(manifest(11),'different-account',workspace(14))).toThrow(/Refresh and unlock/);
  });
});

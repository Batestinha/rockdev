import {expect,it} from 'vitest';
import {ROCK_TYPE_TREE,LAND_OVERLAYS} from '@topomare/rockdev-contracts';
import {ROCK_TYPE_TREE as sharedRockTypes} from '@topomare/rockexplorer/map/rock-types';
import {LAND_OVERLAYS as sharedLandOverlays} from '@topomare/rockexplorer/map/land-overlays';
it('uses the producer taxonomy and land legends in both shared map consumers',()=>{
  expect(sharedRockTypes).toEqual(ROCK_TYPE_TREE);
  expect(sharedLandOverlays).toEqual(LAND_OVERLAYS);
});

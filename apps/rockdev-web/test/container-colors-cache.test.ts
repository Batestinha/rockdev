import {describe,expect,it} from 'vitest';
import {DEFAULT_CONTAINER_BOUNDARY_COLORS} from '@topomare/rockdev-contracts';
import {CONTAINER_COLORS_CACHE_KEY,readContainerColorsCache} from '../src/use-container-colors.js';
describe('shared color offline cache',()=>{
  const policy={schemaVersion:1,revision:7,containerColors:DEFAULT_CONTAINER_BOUNDARY_COLORS,updatedAt:'2026-10-10T12:00:00.000Z',updatedBy:null};
  it('reads validated shared settings, not session expansion preferences',()=>{
    expect(readContainerColorsCache({getItem:key=>{expect(key).toBe(CONTAINER_COLORS_CACHE_KEY);return JSON.stringify(policy);}})).toEqual(policy);
  });
  it.each(['null','invalid',JSON.stringify({colors:{SECTOR:'red'}}),JSON.stringify({...policy,containerColors:{...policy.containerColors,SECTOR:'transparent'}})])('ignores unusable cache %s',value=>{
    expect(readContainerColorsCache({getItem:()=>value})).toBeUndefined();
  });
  it('supports disabled storage',()=>{
    expect(readContainerColorsCache(undefined)).toBeUndefined();expect(readContainerColorsCache({getItem:()=>{throw Error('disabled');}})).toBeUndefined();
  });
});

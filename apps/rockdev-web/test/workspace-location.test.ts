import {describe,expect,it} from 'vitest';
import {readWorkspaceLocation,writeWorkspaceLocation} from '../src/workspace-location.js';

describe('workspace location',()=>{
  it('defaults a clean URL to Map with the compact launcher',()=>{
    expect(readWorkspaceLocation(new URL('https://rockdev.example/'))).toEqual({view:'map',panel:null,place:undefined,candidate:undefined,tab:'overview'});
  });
  it('keeps the selected panel independent from Browse',()=>{
    const url=new URL('https://rockdev.example/?view=browse&panel=discovery&place=place-id');
    expect(readWorkspaceLocation(url)).toMatchObject({view:'browse',panel:'discovery',place:'place-id'});
    expect(writeWorkspaceLocation(url,{view:'browse',panel:'offline',place:undefined,candidate:undefined,tab:'overview'}).search)
      .toBe('?view=browse&panel=offline&tab=overview');
  });
  it('maps older workspace links to the corresponding view and panel',()=>{
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?workspace=places')).view).toBe('browse');
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?workspace=discovery'))).toMatchObject({view:'map',panel:'discovery'});
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?workspace=administration'))).toMatchObject({view:'map',panel:'administration'});
    const legacyRockdb=readWorkspaceLocation(new URL('https://rockdev.example/?tab=catalog'));
    expect(legacyRockdb.tab).toBe('rockdb');
    expect(writeWorkspaceLocation(new URL('https://rockdev.example/?tab=catalog'),legacyRockdb).searchParams.get('tab')).toBe('rockdb');
  });
  it('defaults Browse to Tree and keeps Flat linkable through back navigation',()=>{
    const base=new URL('https://rockdev.example/?view=browse');
    expect(readWorkspaceLocation(base).browseMode).toBe('tree');
    const flat=writeWorkspaceLocation(base,{...readWorkspaceLocation(base),browseMode:'flat'});
    expect(flat.searchParams.get('mode')).toBe('flat');
    expect(readWorkspaceLocation(flat).browseMode).toBe('flat');
    expect(readWorkspaceLocation(base).browseMode).toBe('tree');
  });
});

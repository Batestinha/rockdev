import {describe,expect,it} from 'vitest';
import {readWorkspaceLocation,writeWorkspaceLocation,workspaceNavigationChanged,workspaceReturnView} from '../src/workspace-location.js';

describe('workspace location',()=>{
  it('defaults a clean URL to Map with the compact launcher',()=>{
    expect(readWorkspaceLocation(new URL('https://rockdev.example/'))).toEqual({view:'map',panel:null,place:undefined,candidate:undefined,tab:undefined});
  });
  it('keeps the selected panel independent from Browse',()=>{
    const url=new URL('https://rockdev.example/?view=browse&panel=discovery&place=place-id');
    expect(readWorkspaceLocation(url)).toMatchObject({view:'browse',panel:'discovery',place:'place-id'});
    // No section chosen: the record opens on its own first section (Rockexplorer 2.7.0), and the link carries no tab.
    expect(writeWorkspaceLocation(url,{view:'browse',panel:'offline',place:undefined,candidate:undefined,tab:undefined}).search)
      .toBe('?view=browse&panel=offline');
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?tab=overview')).tab).toBeUndefined();
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?tab=history')).tab).toBeUndefined();
  });
  it('maps older workspace links to the corresponding view and panel',()=>{
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?workspace=places')).view).toBe('browse');
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?workspace=discovery'))).toMatchObject({view:'map',panel:'discovery'});
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?workspace=administration'))).toMatchObject({view:'map',panel:'administration'});
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?tab=media')).tab).toBe('climbing');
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
  it('retains exploration criteria when a list result is shown on the map and reopened',()=>{
    const url=new URL('https://rockdev.example/?view=browse&mode=flat&sort=last-edit&archive=ALL&q=North%20ridge&kind=BOULDER&stage=DEVELOPMENT_STARTED&map=-9,38,17,0');
    const filters=[{key:'HIGHBALL' as const}];
    const map=writeWorkspaceLocation(url,{...readWorkspaceLocation(url),view:'map',place:'selected-place',characteristics:filters});
    expect(readWorkspaceLocation(map)).toMatchObject({view:'map',browseMode:'flat',browseSort:'last-edit',browseArchive:'ALL',
      query:'North ridge',kind:'BOULDER',stage:'DEVELOPMENT_STARTED',characteristics:filters,place:'selected-place'});
    expect(map.searchParams.get('map')).toBe('-9,38,17,0');
    const list=writeWorkspaceLocation(map,{...readWorkspaceLocation(map),view:'browse',place:undefined});
    expect(readWorkspaceLocation(list)).toMatchObject({view:'browse',browseMode:'flat',browseSort:'last-edit',query:'North ridge',characteristics:filters});
  });
  it('preserves media links while the map owns navigation and clears them when Browse closes media',()=>{
    const id='11111111-1111-4111-8111-111111111111';
    const url=new URL(`https://rockdev.example/?view=map&photo=${id}&problem=${id}`);
    const location={view:'map' as const,panel:null,place:undefined,candidate:undefined,tab:'climbing' as const};
    expect(writeWorkspaceLocation(url,location).searchParams.get('photo')).toBe(id);
    expect(writeWorkspaceLocation(url,location).searchParams.get('problem')).toBe(id);
    expect(writeWorkspaceLocation(url,{...location,view:'browse'}).searchParams.has('photo')).toBe(false);
  });
  it('restores a list origin from versioned browser state without accepting an arbitrary destination',()=>{
    expect(workspaceReturnView({rockdevExploration:{version:1,returnView:'browse'}},'map')).toBe('browse');
    expect(workspaceReturnView({rockdevExploration:{version:1,returnView:'https://elsewhere.example'}},'map')).toBe('map');
    expect(workspaceReturnView(null,'browse')).toBe('browse');
  });
  it('ignores invalid filters and bounds shared search input',()=>{
    const url=new URL('https://rockdev.example/?view=browse&kind=INVALID&stage=INVALID&characteristics=%7Bbad');
    url.searchParams.set('q','a'.repeat(1000));
    const parsed=readWorkspaceLocation(url);
    expect(parsed.query).toHaveLength(240);expect(parsed.kind).toBeUndefined();expect(parsed.stage).toBeUndefined();
    expect(parsed.characteristics).toBeUndefined();
    url.searchParams.set('characteristics','x'.repeat(9000));expect(readWorkspaceLocation(url).characteristics).toBeUndefined();
  });
  it('refines a search in the current history entry, with separate steps for view, selection and sort',()=>{
    const url=new URL('https://rockdev.example/?view=browse');
    const typed=writeWorkspaceLocation(url,{...readWorkspaceLocation(url),query:'Ridge',kind:'SECTOR'});
    expect(workspaceNavigationChanged(url,typed)).toBe(false);
    expect(workspaceNavigationChanged(typed,writeWorkspaceLocation(typed,{...readWorkspaceLocation(typed),place:'ridge'}))).toBe(true);
    expect(workspaceNavigationChanged(typed,writeWorkspaceLocation(typed,{...readWorkspaceLocation(typed),view:'map'}))).toBe(true);
    expect(workspaceNavigationChanged(typed,writeWorkspaceLocation(typed,{...readWorkspaceLocation(typed),browseSort:'grade'}))).toBe(true);
  });
});

it('restores a native source and proposal with the search, sector, page and proposal state',()=>{
  const source='aab00000-0000-4000-8000-000000000001',proposal='aab00000-0000-4000-8000-000000000002';
  const url=new URL('https://rockdev.topomare.de/?view=map&panel=imports&source='+source+'&proposal='+proposal+'&sourceTab=proposals&sourceState=sent_back&sourcePage=25&sourceSearch=Guide');
  const location=readWorkspaceLocation(url);
  expect(location.imports).toEqual({source,proposal,tab:'proposals',state:'sent_back',page:25,search:'Guide'});
  const next=writeWorkspaceLocation(url,{...location,panel:null,place:'canonical-id'});
  expect(next.searchParams.has('source')).toBe(false);
  expect(workspaceNavigationChanged(url,next)).toBe(true);
  expect(readWorkspaceLocation(writeWorkspaceLocation(next,location))).toEqual(location);
});

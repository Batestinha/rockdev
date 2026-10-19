import {describe,it,expect} from 'vitest';
import {readWorkspaceLocation,writeWorkspaceLocation,workspaceNavigationChanged} from '../src/workspace-location.js';
describe('task workspace links',()=>{
  it('retains selection and exploration criteria through path, administration and return links',()=>{
    const start=new URL('https://rockdev.example/?view=browse&q=ridge&mode=flat&sort=grade&place=selected&map=-9,38,17,0');
    const paths=writeWorkspaceLocation(start,{...readWorkspaceLocation(start),panel:'paths',pathView:'approaches'});
    expect(readWorkspaceLocation(paths)).toMatchObject({panel:'paths',pathView:'approaches',query:'ridge',place:'selected',browseMode:'flat',browseSort:'grade'});
    const admin=writeWorkspaceLocation(paths,{...readWorkspaceLocation(paths),panel:'administration',adminView:'datasets'});
    expect(readWorkspaceLocation(admin)).toMatchObject({panel:'administration',adminView:'datasets',pathView:'approaches'});
    expect(admin.searchParams.get('map')).toBe('-9,38,17,0');
    expect(workspaceNavigationChanged(paths,admin)).toBe(true);
    expect(readWorkspaceLocation(paths).panel).toBe('paths');
    expect(readWorkspaceLocation(start).view).toBe('browse');
  });
  it('rejects unknown task sections and preserves old URLs',()=>{
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?panel=paths&pathView=bad&adminView=bad'))).toMatchObject({panel:'paths'});
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?panel=paths&pathView=bad')).pathView).toBeUndefined();
    expect(readWorkspaceLocation(new URL('https://rockdev.example/?workspace=administration&tab=catalog'))).toMatchObject({panel:'administration',tab:'rockdb'});
  });
});

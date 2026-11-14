import {describe,expect,it} from 'vitest';
import {buildMapNodesV1,mapHierarchyExpansion} from '../src/rockdev-map-nodes.js';
import type {RockdevPlaceV4} from '../src/rockdev-places.js';
// Each place has its own position, a degree apart (about 90 px at z6), so the shared collision pass (overlapping named
// places merge, Rockexplorer 1.17+) never decides what these expansion cases show.
const positions=new Map<string,number>();
const place=(placeId:string,kind:RockdevPlaceV4['kind'],parentPlaceId:string|null)=>{
  const lng=-9+(positions.get(placeId)??positions.set(placeId,positions.size).get(placeId)!);
  return {placeId,kind,parentPlaceId,name:placeId,featureKind:'BOULDER',lifecycle:'DEVELOPMENT_STARTED',
    labelPoint:{type:'Point',coordinates:[lng,38]},location:{type:'Point',coordinates:[lng,38]}} as RockdevPlaceV4;
};
const tree=[place('r1','REGION',null),place('r2','REGION',null),
  place('a1','AREA','r1'),place('a2','AREA','r1'),place('a3','AREA','r2'),
  place('s1','SECTOR','a1'),place('s2','SECTOR','a1'),place('s3','SECTOR','a2'),
  place('b1','BOULDER','s1'),place('b2','BOULDER','s1'),place('b3','BOULDER','s2')];
const nodes=(id:string,zoom=22)=>buildMapNodesV1(tree,zoom,undefined,mapHierarchyExpansion(tree,id)).map(n=>n.key);
describe('branch-specific hierarchy expansion',()=>{
  it('opens a region while retaining other regions at region level',()=>expect(nodes('r1')).toEqual(['place:a1','place:a2','place:r2']));
  it('opens an area while retaining its area and region siblings',()=>expect(nodes('a1')).toEqual(['place:a2','place:r2','place:s1','place:s2']));
  it('opens a sector while retaining neighboring sectors, areas and regions',()=>expect(nodes('s1')).toEqual(['place:a2','place:b1','place:b2','place:r2','place:s2']));
  it('selecting a boulder retains the exact container expansion at every zoom',()=>{
    for(const zoom of [6,13,16,22])expect(nodes('b1',zoom)).toEqual(nodes('s1'));
  });
  it('switching a sibling collapses the former branch and reveals the new children',()=>{
    expect(nodes('s2')).toEqual(['place:a2','place:b3','place:r2','place:s1']);
    expect(nodes('a2')).toEqual(['place:a1','place:r2','place:s3']);
    expect(nodes('r2')).toEqual(['place:a3','place:r1']);
  });
  it('does not restore features removed by filters',()=>{
    const visible=tree.filter(p=>p.placeId!=='s2'&&p.placeId!=='b3'&&p.placeId!=='b2');
    expect(buildMapNodesV1(visible,22,undefined,mapHierarchyExpansion(tree,'b1')).map(n=>n.key)).toEqual(['place:a2','place:b1','place:r2']);
  });
  it('retains automatic browsing without a selection and bounds broken ancestor cycles',()=>{
    expect(mapHierarchyExpansion(tree,undefined)).toBeUndefined();
    expect(mapHierarchyExpansion(tree,'missing')).toBeUndefined();
    expect(mapHierarchyExpansion([place('a','AREA','s'),place('s','SECTOR','a')],'s')?.openContainerIds).toEqual(['a','s']);
    expect(buildMapNodesV1(tree,6).map(n=>n.key)).toEqual(['place:r1','place:r2']);
  });
});

import {describe,expect,it} from 'vitest';
import {buildMapNodesV1,type RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {hierarchyContext,filterHierarchyPlaces,containerFootprintGeoJson} from '../src/map-hierarchy-context.js';
import {mapVectorKinds,defaultMapVectorStages} from '../src/map-vector-filter.js';
const place=(placeId:string,kind:RockdevPlaceV4['kind'],parentPlaceId:string|null)=>({
  placeId,name:placeId,kind,parentPlaceId,featureKind:'BOULDER',lifecycle:'POTENTIAL_UNVISITED',
  labelPoint:{type:'Point',coordinates:[-9,38]},location:{type:'Point',coordinates:[-9,38]},
  footprint:{type:'Polygon',coordinates:[[[-9,38],[-8,38],[-8,39],[-9,38]]]},characteristics:[],
} as unknown as RockdevPlaceV4);
const tree=[place('r','REGION',null),place('rr','REGION',null),place('a','AREA','r'),place('aa','AREA','r'),
  place('s','SECTOR','a'),place('ss','SECTOR','a'),place('b','BOULDER','s'),place('bb','BOULDER','ss'),place('ab','BOULDER','aa')];
const options={kinds:mapVectorKinds,stages:defaultMapVectorStages,query:'',characteristics:[],remoteMatchedIds:new Set<string>()};
describe('shared map navigation context',()=>{
  it('publishes configured MapLibre footprint colors without mutating hierarchy or geometry',()=>{
    const context=hierarchyContext(tree,'b',new Set(tree.map(p=>p.placeId))),colors={REGION:'#123456',AREA:'#654321',SECTOR:'#ABCDEF'};
    const before=containerFootprintGeoJson(context.footprints).features,after=containerFootprintGeoJson(context.footprints,colors).features;
    expect(after).toEqual(before.map(feature=>({...feature,properties:{...feature.properties,color:colors[feature.properties!.kind as keyof typeof colors]}})));
  });
  it.each(['s','b'])('retains orange sectors and ancestors for %s without extra ancestor click targets',id=>{
    const context=hierarchyContext(tree,id,new Set(tree.map(p=>p.placeId)));
    expect(context.footprints.map(p=>p.place.placeId)).toEqual(['r','rr','a','aa','s','ss']);
    expect(context.footprints.filter(p=>p.interactive).map(p=>p.place.placeId)).toEqual(['rr','aa','ss']);
    expect(context.footprints.filter(p=>p.active).map(p=>p.place.placeId)).toEqual(['s']);
    const features=containerFootprintGeoJson(context.footprints).features;
    expect(features).toHaveLength(6);
    expect(features.map(f=>f.properties?.color)).toEqual(['#A855F7','#A855F7','#22D3EE','#22D3EE','#F4511E','#F4511E']);
    expect(features.at(-1)?.properties).toMatchObject({placeId:'s',opacity:.12,width:3});
    expect(features.find(f=>f.id==='a')?.properties).toMatchObject({opacity:.035,width:1.5,interactive:false});
  });
  it('does not resurrect hidden siblings or their descendants after filtering out container kinds',()=>{
    const expansion=hierarchyContext(tree,'b',new Set()).expansion!;
    const filtered=filterHierarchyPlaces(tree,{...options,kinds:['BOULDER'],expansion});
    expect(filtered.map(p=>p.placeId)).toEqual(['b']);
    const context=hierarchyContext(tree,'b',new Set(filtered.map(p=>p.placeId)));
    expect(context.footprints.every(p=>!p.interactive)).toBe(true);
    expect(buildMapNodesV1(filtered,22,undefined,expansion).map(n=>n.key)).toEqual(['place:b']);
  });
  it('switches sibling branches at every level, with no accumulated visited branch',()=>{
    for(const [id,expected] of [['ss',['a','aa','r','rr','s','ss','bb']],['aa',['a','aa','ab','r','rr']],['rr',['r','rr']]] as const){
      const expansion=hierarchyContext(tree,id,new Set()).expansion!;
      expect(filterHierarchyPlaces(tree,{...options,expansion}).map(p=>p.placeId).sort()).toEqual([...expected].sort());
    }
  });
  it('applies stage, search and characteristic filters to selected children too',()=>{
    expect(filterHierarchyPlaces(tree,{...options,stages:['BUSTED']})).toEqual([]);
    expect(filterHierarchyPlaces(tree,{...options,query:'bb'}).map(p=>p.placeId)).toEqual(['bb']);
    expect(filterHierarchyPlaces(tree,{...options,characteristics:[{key:'TIDE_DEPENDENT'}]})).toEqual([]);
  });
  it('closing the selection clears footprints and restores automatic zoom browsing',()=>{
    expect(hierarchyContext(tree,undefined,new Set())).toEqual({expansion:undefined,footprints:[]});
  });
  it('keeps eligible search-area outlines visible without opening a detail panel',()=>{
    const search=place('search','SEARCH_AREA',null),hidden=place('hidden','SEARCH_AREA',null);
    const context=hierarchyContext([...tree,search,hidden],undefined,new Set(['search']));
    expect(context.expansion).toBeUndefined();
    expect(context.footprints).toEqual([{place:search,active:false,interactive:true}]);
    expect(containerFootprintGeoJson(context.footprints).features[0]?.geometry).toEqual('footprint' in search?search.footprint:undefined);
  });
  it('keeps filtered search areas hidden while another hierarchy branch is open',()=>{
    const search=place('search','SEARCH_AREA',null),hidden=place('hidden','SEARCH_AREA',null),nested=place('nested','SEARCH_AREA','aa');
    const context=hierarchyContext([...tree,search,hidden,nested],'b',new Set(['b','search']));
    expect(context.footprints.filter(p=>p.place.kind==='SEARCH_AREA')).toEqual([{place:search,active:false,interactive:true}]);
  });
  it('highlights an opened search area and retains its outline on close',()=>{
    const search=place('search','SEARCH_AREA',null),eligible=new Set(['search']);
    expect(hierarchyContext([search],'search',eligible).footprints).toEqual([{place:search,active:true,interactive:false}]);
    expect(hierarchyContext([search],undefined,eligible).footprints).toEqual([{place:search,active:false,interactive:true}]);
    expect(hierarchyContext([search],undefined,new Set()).footprints).toEqual([]);
  });
});

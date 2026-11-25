import {describe,expect,it} from 'vitest';
import {buildMapNodesV1,type RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {hierarchyContext,filterHierarchyPlaces,containerFootprintGeoJson} from '../src/map-hierarchy-context.js';
import {mapVectorKinds,defaultMapVectorStages} from '../src/map-vector-filter.js';
const place=(placeId:string,kind:RockdevPlaceV4['kind'],parentPlaceId:string|null)=>({
  placeId,name:placeId,kind,parentPlaceId,featureKind:'BOULDER',lifecycle:'DEVELOPMENT_STARTED',
  labelPoint:{type:'Point',coordinates:[-9,38]},location:{type:'Point',coordinates:[-9,38]},
  footprint:{type:'Polygon',coordinates:[[[-9,38],[-8,38],[-8,39],[-9,38]]]},characteristics:[],
} as unknown as RockdevPlaceV4);
const tree=[place('r','REGION',null),place('rr','REGION',null),place('a','AREA','r'),place('aa','AREA','r'),
  place('s','SECTOR','a'),place('ss','SECTOR','a'),place('b','BOULDER','s'),place('bb','BOULDER','ss'),place('ab','BOULDER','aa')];
const options={kinds:mapVectorKinds,stages:defaultMapVectorStages,characteristics:[],remoteMatchedIds:new Set<string>()};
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
    expect(features.find(f=>f.id==='a')?.properties).toMatchObject({opacity:.01,lineOpacity:.3,width:1,interactive:false});
  });
  it('keeps the chain above what a kind filter shows, without resurrecting hidden siblings or their descendants',()=>{
    const expansion=hierarchyContext(tree,'b',new Set()).expansion!;
    const filtered=filterHierarchyPlaces(tree,{...options,kinds:['BOULDER'],expansion});
    // Never containerless (user, 11-21): b keeps its sector, area and region; the closed siblings stay hidden.
    expect(filtered.map(p=>p.placeId)).toEqual(['r','a','s','b']);
    const context=hierarchyContext(tree,'b',new Set(filtered.map(p=>p.placeId)));
    expect(context.footprints.every(p=>!p.interactive)).toBe(true);
    const keys=buildMapNodesV1(filtered,22,undefined,expansion).map(n=>n.key);
    expect(keys).toContain('place:b');
    expect(keys.filter(key=>['place:rr','place:aa','place:ss','place:bb','place:ab'].includes(key))).toEqual([]);
  });
  it('switches sibling branches at every level, with no accumulated visited branch',()=>{
    for(const [id,expected] of [['ss',['a','aa','r','rr','s','ss','bb']],['aa',['a','aa','ab','r','rr']],['rr',['r','rr']]] as const){
      const expansion=hierarchyContext(tree,id,new Set()).expansion!;
      expect(filterHierarchyPlaces(tree,{...options,expansion}).map(p=>p.placeId).sort()).toEqual([...expected].sort());
    }
  });
  it('applies stage and characteristic filters to selected children too',()=>{
    expect(filterHierarchyPlaces(tree,{...options,stages:[]})).toEqual([]);
    expect(filterHierarchyPlaces(tree,{...options,characteristics:[{key:'TIDE_DEPENDENT'}]})).toEqual([]);
  });
  it("the list's stage filter keeps the containers above what it shows, and only those (user, 11-21)",()=>{
    const staged=tree.map(p=>p.placeId==='b'?{...p,lifecycle:'DEVELOPMENT_ADVANCED'} as RockdevPlaceV4:p);
    expect(filterHierarchyPlaces(staged,{...options,stage:'DEVELOPMENT_ADVANCED'}).map(p=>p.placeId)).toEqual(['r','a','s','b']);
    expect(filterHierarchyPlaces(staged,{...options,stages:['DEVELOPMENT_ADVANCED']}).map(p=>p.placeId)).toEqual(['r','a','s','b']);
    // The list's kind filter and a characteristic filter keep the chain too.
    expect(filterHierarchyPlaces(tree,{...options,kind:'BOULDER'}).map(p=>p.placeId)).toEqual(tree.map(p=>p.placeId).filter(id=>id!=='rr'));
    const tide=[{key:'TIDE_DEPENDENT',valueSchemaVersion:1,resolution:'DIRECT',sourceSubject:{kind:'PLACE',subjectId:'b'},
      value:{maximumUsableHeightMetres:1.2,referenceStation:'Cascais',datum:'CHART_DATUM'}}];
    const tidal=tree.map(p=>p.placeId==='b'?{...p,characteristics:tide} as unknown as RockdevPlaceV4:p);
    expect(filterHierarchyPlaces(tidal,{...options,characteristics:[{key:'TIDE_DEPENDENT'}]}).map(p=>p.placeId)).toEqual(['r','a','s','b']);
  });
  it('keeps the chain above a pending climb and drops its siblings',()=>{
    const pending=tree.map(p=>p.placeId==='b'?{...p,record:{review:'PENDING'}} as unknown as RockdevPlaceV4:p);
    expect(filterHierarchyPlaces(pending,{...options,pendingOnly:true}).map(p=>p.placeId)).toEqual(['r','a','s','b']);
  });
  it('closing the selection clears footprints and restores automatic zoom browsing',()=>{
    expect(hierarchyContext(tree,undefined,new Set())).toEqual({expansion:undefined,footprints:[],accessSectorIds:[],parkingPlaceIds:[]});
  });
  it('keeps unselected search-area outlines hidden',()=>{
    const search=place('search','SEARCH_AREA',null),hidden=place('hidden','SEARCH_AREA',null);
    const context=hierarchyContext([...tree,search,hidden],undefined,new Set(['search']));
    expect(context.expansion).toBeUndefined();
    expect(context.footprints).toEqual([]);
    expect(containerFootprintGeoJson(context.footprints).features).toEqual([]);
  });
  it('keeps filtered search areas hidden while another hierarchy branch is open',()=>{
    const search=place('search','SEARCH_AREA',null),hidden=place('hidden','SEARCH_AREA',null),nested=place('nested','SEARCH_AREA','aa');
    const context=hierarchyContext([...tree,search,hidden,nested],'b',new Set(['b','search']));
    expect(context.footprints.filter(p=>p.place.kind==='SEARCH_AREA')).toEqual([]);
  });
  it('shows only the opened search area and clears its outline on close',()=>{
    const search=place('search','SEARCH_AREA',null),eligible=new Set(['search']);
    expect(hierarchyContext([search],'search',eligible).footprints).toEqual([{place:search,active:true,interactive:false}]);
    expect(hierarchyContext([search],undefined,eligible).footprints).toEqual([]);
    expect(hierarchyContext([search],undefined,new Set()).footprints).toEqual([]);
  });
});

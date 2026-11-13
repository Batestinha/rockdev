import {describe,expect,it,vi} from 'vitest';
import {createMapLibreHitDispatcher,mapLibreHits,type MapLibreHitContext} from '../src/maplibre-map-hits.js';
import {discoveryMapModel} from '../src/discovery-map.js';
import {preferMarkerHits} from '../src/map-hits.js';
import type {DiscoveryMapMarker} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from '../src/current-places.js';

const point={type:'Point' as const,coordinates:[-9,38]};
const footprint={type:'Polygon' as const,coordinates:[[[-9.1,38],[-9,38],[-9,38.1],[-9.1,38]]]};
const place={placeId:'sector',parentPlaceId:null,kind:'SECTOR',name:'Sector',lifecycle:'POTENTIAL_UNVISITED',footprint} as RockdevPlaceV4;
const candidate=(id:string)=>({candidateId:id,candidateKind:'BOULDER',status:'POTENTIAL_UNVISITED',location:point} as DiscoveryMapMarker);
const context:MapLibreHitContext={places:[place],footprints:[{place:place as never,active:false,interactive:true}],candidates:[],candidatesVisible:true,access:undefined};
const feature=(source:string,layer:string,properties:Record<string,unknown>,geometry:GeoJSON.Geometry=point)=>({source,layer:{id:layer},properties,geometry});
const map=(features:unknown[],leaves:unknown[]=[])=>({queryRenderedFeatures:vi.fn(()=>features),getSource:()=>({getClusterLeaves:vi.fn(async()=>leaves)}),
  getBounds:()=>({getWest:()=>-10,getSouth:()=>37,getEast:()=>-8,getNorth:()=>39}),getCanvas:()=>({clientWidth:1200,clientHeight:800}),getBearing:()=>0,
  unproject:()=>({lng:-9,lat:38}),getZoom:()=>14,flyTo:vi.fn(),fitBounds:vi.fn()});
describe('MapLibre native typed hit collection',()=>{
  it('selects a point-only gym marker and drops it when the gym is filtered out',async()=>{
    const gym={...place,placeId:'gym',kind:'CLIMBING_FACILITY',name:'Board gym',labelPoint:point,footprint:null} as RockdevPlaceV4;
    const native=map([feature('rockdev-places','rockdev-places',{id:'gym'})]),deliver=vi.fn();
    const latest={...context,places:[gym],footprints:[]};
    createMapLibreHitDispatcher().dispatch(native as never,{x:20,y:30},()=>latest,deliver);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0]![0].hits).toHaveLength(1);
    expect(deliver.mock.calls[0]![0].hits[0]).toMatchObject({id:'gym',kind:'PLACE',objectType:'CLIMBING_FACILITY',geometry:point,marker:true});
    expect(deliver.mock.calls[0]![0].hits[0].stage).toBeUndefined();
    expect((await mapLibreHits(native as never,{x:20,y:30},{...latest,places:[]})).hits).toEqual([]);
  });

  it('resolves shared groups synchronously from current records and filters',()=>{
    const searchArea={...place,placeId:'same-id',kind:'SEARCH_AREA',labelPoint:point} as RockdevPlaceV4;
    const otherArea={...searchArea,placeId:'second'};
    const candidates=[candidate('a'),candidate('b')];
    const discovery=discoveryMapModel({hierarchyPlaces:[searchArea,otherArea],detectorCandidates:candidates,showDetectorCandidates:true});
    const features=discovery.nodes(14).map(node=>feature(node.family==='SEARCH_AREA'?'rockdev-search-areas':'rockdev-detector-candidates','groups',{nodeKey:node.key}));
    const native=map(features),ctx={...context,places:[searchArea,otherArea],candidates,discovery};
    expect(preferMarkerHits(mapLibreHits(native as never,{x:0,y:0},ctx)).hits.map(h=>h.key).sort()).toEqual(['candidate:a','candidate:b','place:same-id','place:second']);
    const filtered={...ctx,candidatesVisible:false,places:[],discovery:discoveryMapModel({hierarchyPlaces:[],detectorCandidates:[],showDetectorCandidates:false})};
    expect(mapLibreHits(native as never,{x:0,y:0},filtered).hits).toEqual([]);
  });
  it('selects a single search area from its own layer',async()=>{
    const searchArea={...place,placeId:'area',kind:'SEARCH_AREA'} as RockdevPlaceV4;
    const native=map([feature('rockdev-search-areas','rockdev-search-areas',{id:'area',placeId:'area'})]);
    expect((await mapLibreHits(native as never,{x:0,y:0},{...context,places:[searchArea]})).hits.map(h=>h.key)).toEqual(['place:area']);
  });
  it('combines cross-type hits, deduplicates symbols/outlines/casings, and never moves the camera',async()=>{
    const native=map([feature('rockdev-places','rockdev-places',{id:'sector'}),
      feature('rockdev-selected-footprint','footprints',{placeId:'sector'},footprint),
      feature('vector','basemap-roads-fill',{osmWayId:123,name:'Road'}),feature('vector','basemap-roads-casing',{osmWayId:123,name:'Road'}),
      feature('vector','basemap-poi-icons',{id:456,name:'Water'}),feature('scan','rockdev-scan-coverage-fill',{id:'scan-cell',name:'Cell'},footprint)]);
    const result=await mapLibreHits(native as never,{x:20,y:30},context);
    expect(result.hits.map(hit=>hit.kind).sort()).toEqual(['PLACE','POI','ROAD','SCAN_CELL']);
    expect(result.coordinate).toEqual([-9,38]);expect(native.flyTo).not.toHaveBeenCalled();expect(native.fitBounds).not.toHaveBeenCalled();
  });
  it('excludes filtered places and noninteractive ancestor context',async()=>{
    const native=map([feature('rockdev-selected-footprint','footprints',{placeId:'sector'},footprint),feature('rockdev-places','rockdev-places',{id:'filtered'})]);
    expect((await mapLibreHits(native as never,{x:0,y:0},{...context,footprints:[{place:place as never,active:true,interactive:false}]})).hits).toEqual([]);
  });

  it('caps dense native hit queries and reports truncation',async()=>{
    const native=map(Array.from({length:2001},(_,id)=>feature('vector','roads-fill',{id})));
    const result=await mapLibreHits(native as never,{x:0,y:0},context);
    expect(result.hits).toHaveLength(1000);expect(result.truncated).toBe(true);
  });
  it('dispatches ordinary hits synchronously instead of losing them to a refresh microtask',async()=>{
    const native=map([feature('rockdev-places','rockdev-places',{id:'sector'})]),deliver=vi.fn();
    let latest=context;
    queueMicrotask(()=>{latest={...context,places:[{...place,name:'Refreshed sector'}]};});
    createMapLibreHitDispatcher().dispatch(native as never,{x:0,y:0},()=>latest,deliver);
    expect(deliver).toHaveBeenCalledTimes(1);
    expect(deliver.mock.calls[0]![0].hits[0].name).toBe('Sector');
    await Promise.resolve();expect(latest).not.toBe(context);expect(deliver).toHaveBeenCalledTimes(1);
  });



  it('selects an area candidate from its footprint, and ignores that fill when candidates are hidden',async()=>{
    const native=map([feature('rockdev-detector-areas','rockdev-detector-area-selected-fill',{id:'area-1'},footprint)]);
    const visible=await mapLibreHits(native as never,{x:0,y:0},{...context,candidates:[candidate('area-1')]});
    expect(visible.hits.map(hit=>hit.key)).toEqual(['candidate:area-1']);
    const hidden=await mapLibreHits(native as never,{x:0,y:0},{...context,candidates:[candidate('area-1')],candidatesVisible:false});
    expect(hidden.hits).toEqual([]);
  });
  it('drops removed parking extras',async()=>{
    const native=map([]);
    const removed={key:'parking:p',kind:'PARKING' as const,id:'p',name:'Old parking',objectType:'Parking',geometry:point};
    const result=await mapLibreHits(native as never,{x:0,y:0},()=>context,[removed]);
    expect(result.hits).toEqual([]);
  });
});

import {describe,expect,it,vi} from 'vitest';
import {createMapLibreHitDispatcher,mapLibreHits,type MapLibreHitContext} from '../src/maplibre-map-hits.js';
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
  it('opens search-area and opportunity clusters from their own sources, keeping saved areas when suggestions are hidden',async()=>{
    // Search areas and opportunities cluster apart (user, 2026-11-13); cluster ids are only unique within a source.
    const searchArea={...place,placeId:'same-id',kind:'SEARCH_AREA'} as RockdevPlaceV4;
    const native=map([feature('rockdev-selected-footprint','footprints',{placeId:'same-id'},footprint),
      feature('rockdev-search-areas','rockdev-search-area-clusters',{cluster_id:7}),feature('rockdev-detector-candidates','rockdev-detector-clusters',{cluster_id:7})]);
    const leaves:Record<string,unknown[]>={'rockdev-search-areas':[{properties:{id:'same-id',placeId:'same-id'}}],'rockdev-detector-candidates':[{properties:{id:'same-id'}}]};
    const requested:string[]=[];
    native.getSource=((name:string)=>({getClusterLeaves:vi.fn(async()=>{requested.push(name);return leaves[name]??[];})})) as never;
    let latest={...context,places:[searchArea],candidates:[candidate('same-id')],footprints:[{place:searchArea as never,active:false,interactive:true}]};
    expect(preferMarkerHits(await mapLibreHits(native as never,{x:0,y:0},()=>latest)).hits.map(h=>h.key).sort()).toEqual(['candidate:same-id','place:same-id']);
    expect(requested.sort()).toEqual(['rockdev-detector-candidates','rockdev-search-areas']);
    const pending=mapLibreHits(native as never,{x:0,y:0},()=>latest);
    latest={...latest,candidatesVisible:false};
    expect((await pending).hits.map(h=>h.key)).toEqual(['place:same-id']);
    const filtered=mapLibreHits(native as never,{x:0,y:0},()=>latest);latest={...latest,places:[]};
    expect((await filtered).hits).toEqual([]);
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
  it('expands cluster members into the same chooser and retains unrelated hits on a replaced cluster index',async()=>{
    const native=map([feature('rockdev-detector-candidates','cluster',{cluster_id:7}),feature('vector','roads-fill',{id:3})],
      [{properties:{id:'candidate-a'}},{properties:{id:'candidate-b'}}]);
    const ctx={...context,candidates:[candidate('candidate-a'),candidate('candidate-b')]};
    const result=await mapLibreHits(native as never,{x:0,y:0},ctx);
    expect(result.hits).toHaveLength(3);expect(result.truncated).toBe(false);
    native.getSource=()=>({getClusterLeaves:vi.fn(async()=>{throw Error('source replaced');})});
    const retired=await mapLibreHits(native as never,{x:0,y:0},ctx);
    expect(retired.hits.map(hit=>hit.kind)).toEqual(['ROAD']);expect(retired.truncated).toBe(true);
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
  it('resolves delayed clusters using refreshed facts and filters, keeping the click camera',async()=>{
    const native=map([feature('rockdev-detector-candidates','cluster',{cluster_id:7}),
      feature('rockdev-places','rockdev-places',{id:'sector'})]);
    let release!:(leaves:unknown[])=>void;
    const leaves=new Promise<unknown[]>(resolve=>{release=resolve;});
    native.getSource=()=>({getClusterLeaves:vi.fn(()=>leaves)});
    let latest={...context,candidates:[candidate('a'),candidate('b')]};
    const pending=mapLibreHits(native as never,{x:0,y:0},()=>latest);
    latest={...latest,places:[{...place,name:'Updated sector'}],candidates:[candidate('b')]};
    native.unproject=()=>({lng:1,lat:2});native.getZoom=()=>20;
    release([{properties:{id:'a'}},{properties:{id:'b'}}]);
    const result=await pending;
    expect(result.hits.map(hit=>hit.key).sort()).toEqual(['candidate:b','place:sector']);
    expect(result.hits.find(hit=>hit.kind==='PLACE')?.name).toBe('Updated sector');
    expect(result.coordinate).toEqual([-9,38]);expect(result.zoom).toBe(16);
  });
  it('does not resurrect hidden cluster members or noninteractive ancestor footprints',async()=>{
    const native=map([feature('rockdev-detector-candidates','cluster',{cluster_id:7}),
      feature('rockdev-selected-footprint','footprints',{placeId:'sector'},footprint)], [{properties:{id:'a'}}]);
    let latest={...context,candidates:[candidate('a')]};
    const pending=mapLibreHits(native as never,{x:0,y:0},()=>latest);
    latest={...latest,candidatesVisible:false,footprints:[{place:place as never,active:true,interactive:false}]};
    expect((await pending).hits).toEqual([]);
  });
  it('a late cluster response cannot overwrite a newer click or a cancelled view',async()=>{
    const native=map([feature('rockdev-detector-candidates','cluster',{cluster_id:7})]);
    let release!:(leaves:unknown[])=>void;
    native.getSource=()=>({getClusterLeaves:vi.fn(()=>new Promise<unknown[]>(resolve=>{release=resolve;}))});
    const ctx={...context,candidates:[candidate('a')]},dispatcher=createMapLibreHitDispatcher(),deliver=vi.fn();
    dispatcher.dispatch(native as never,{x:0,y:0},()=>ctx,deliver);
    const ordinary=map([feature('rockdev-places','rockdev-places',{id:'sector'})]);
    dispatcher.dispatch(ordinary as never,{x:0,y:0},()=>ctx,deliver);
    release([{properties:{id:'a'}}]);await new Promise(resolve=>setTimeout(resolve,0));
    expect(deliver).toHaveBeenCalledTimes(1);expect(deliver.mock.calls[0]![0].hits[0].key).toBe('place:sector');
    dispatcher.dispatch(native as never,{x:0,y:0},()=>ctx,deliver);dispatcher.cancel();
    release([{properties:{id:'a'}}]);await new Promise(resolve=>setTimeout(resolve,0));
    expect(deliver).toHaveBeenCalledTimes(1);
  });
  it('selects an area candidate from its footprint, and ignores that fill when candidates are hidden',async()=>{
    const native=map([feature('rockdev-detector-areas','rockdev-detector-area-selected-fill',{id:'area-1'},footprint)]);
    const visible=await mapLibreHits(native as never,{x:0,y:0},{...context,candidates:[candidate('area-1')]});
    expect(visible.hits.map(hit=>hit.key)).toEqual(['candidate:area-1']);
    const hidden=await mapLibreHits(native as never,{x:0,y:0},{...context,candidates:[candidate('area-1')],candidatesVisible:false});
    expect(hidden.hits).toEqual([]);
  });
  it('drops removed parking extras while a cluster is loading',async()=>{
    const native=map([feature('rockdev-detector-candidates','cluster',{cluster_id:7})],[{properties:{id:'a'}}]);
    const removed={key:'parking:p',kind:'PARKING' as const,id:'p',name:'Old parking',objectType:'Parking',geometry:point};
    const result=await mapLibreHits(native as never,{x:0,y:0},()=>context,[removed]);
    expect(result.hits).toEqual([]);
  });
});

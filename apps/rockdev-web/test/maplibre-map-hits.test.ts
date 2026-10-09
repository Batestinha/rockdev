import {describe,expect,it,vi} from 'vitest';
import {mapLibreHits,type MapLibreHitContext} from '../src/maplibre-map-hits.js';
import type {RockdevPlaceV4,DiscoveryMapMarker} from '@topomare/rockdev-contracts';

const point={type:'Point' as const,coordinates:[-9,38]};
const footprint={type:'Polygon' as const,coordinates:[[[-9.1,38],[-9,38],[-9,38.1],[-9.1,38]]]};
const place={placeId:'sector',parentPlaceId:null,kind:'SECTOR',name:'Sector',lifecycle:'POTENTIAL_UNVISITED',footprint} as RockdevPlaceV4;
const candidate=(id:string)=>({candidateId:id,candidateKind:'BOULDER',status:'POTENTIAL_UNVISITED',location:point} as DiscoveryMapMarker);
const context:MapLibreHitContext={places:[place],footprints:[{place:place as never,active:false,interactive:true}],candidates:[],candidatesVisible:true,access:undefined};
const feature=(source:string,layer:string,properties:Record<string,unknown>,geometry:GeoJSON.Geometry=point)=>({source,layer:{id:layer},properties,geometry});
const map=(features:unknown[],leaves:unknown[]=[])=>({queryRenderedFeatures:vi.fn(()=>features),getSource:()=>({getClusterLeaves:vi.fn(async()=>leaves)}),
  unproject:()=>({lng:-9,lat:38}),getZoom:()=>14,flyTo:vi.fn(),fitBounds:vi.fn()});
describe('MapLibre native typed hit collection',()=>{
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
});

import {describe,expect,it} from 'vitest';
import type {MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {adjacentGeologyStates,defaultRasterState,workspaceDisplayCatalog,workspaceOfflineSourceIds,workspaceRasterLayers,workspaceMapAttributions} from '../src/workspace-map-layers.js';

const layer=(id:string,kind:MapLayerDescriptor['kind']):MapLayerDescriptor=>({
  id,title:id,kind,modality:kind==='IMAGERY'?'VISUAL':'LIDAR',revision:'1',availability:'READY',
  minimumZoom:0,maximumZoom:18,tiles:`/tiles/${id}/{z}/{x}/{y}.png`,legend:[],sources:[],
  sourcesTruncated:false,cells:[],footprint:null,offlineAllowed:true,delivery:'IMMUTABLE',
  provider:{title:'RockDev',attribution:'RockDev',url:'https://example.test/',note:'Fixture'},
});

describe('workspace LiDAR layers',()=>{
  it('credits terrain with imagery off, deduplicates shared terrain credits, and does not credit inactive 2D sources in 3D',()=>{
    const osm={text:'© OpenStreetMap contributors',url:'https://www.openstreetmap.org/copyright'};
    const terrain={text:'DGT MDT10m2024 · CC BY 4.0',url:'https://example.test/terrain'};
    const catalog={sources:[{sourceId:'base',role:'VECTOR_BASEMAP',attribution:osm},
      {sourceId:'configured-terrain',role:'LIDAR_DEM',attribution:terrain},
      {sourceId:'configured-contours',role:'LIDAR_CONTOURS',attribution:terrain}]} as any;
    expect(workspaceMapAttributions(catalog,'TOPOGRAPHIC',true,true,[])).toEqual([osm,terrain]);
    expect(workspaceMapAttributions(catalog,'PLAIN',true,false,[])).toEqual([osm]);
    expect(workspaceMapAttributions(catalog,'TOPOGRAPHIC',false,true,[])).toEqual([osm]);
    expect(workspaceMapAttributions(catalog,'TOPOGRAPHIC',false,false,[])).toEqual([]);
    expect(workspaceMapAttributions(undefined,'PLAIN',false,false,[layer('lneg-rock-types','GEOLOGY')]))
      .toEqual([{text:'RockDev',url:'https://example.test/'}]);
  });
  it('carries the actual DGT source revision into the raster cache boundary',()=>{
    const source={sourceId:'ortofotos',sourceVersion:'2026-10-review-2',kind:'RASTER_PMTILES',title:'DGT',
      minimumZoom:0,maximumZoom:19,tileSize:256,archiveUrl:'https://example.test/dgt.pmtiles',
      attribution:{text:'DGT',url:'https://example.test'}};
    expect(workspaceRasterLayers([],{sources:[source]} as never)[0]?.revision).toBe(source.sourceVersion);
  });
  it('merges normal imagery but pins evidence inspection without national substitution',()=>{
    const source={sourceId:'ortofotos',sourceVersion:'2',kind:'XYZ_RASTER',title:'DGT',minimumZoom:0,maximumZoom:19,
      tileSize:256,urlTemplate:'/api/v4/rockdev/map-tiles/ortofotos/2/{z}/{x}/{y}.png',attribution:{text:'DGT',url:'https://example.test'}};
    const local={...layer('discovery-imagery','IMAGERY'),revision:'123'};
    const normal=workspaceRasterLayers([local],{sources:[source]} as never);
    expect(normal.map(l=>l.id)).toEqual(['ortofotos']);expect(normal[0]?.tiles).toContain('localPublicationRevision=123');
    expect(workspaceRasterLayers([local],{sources:[source]} as never,'source-a').map(l=>l.id)).toEqual(['discovery-imagery']);
  });
  it('does not drape top-down imagery or thematic rasters over the native 3D textures by default',()=>{
    for(const item of [layer('ortofotos','IMAGERY'),layer('discovery-imagery','IMAGERY'),layer('lneg-rock-types','GEOLOGY')]){
      expect(defaultRasterState(item,true).visible).toBe(false);
    }
    expect(defaultRasterState(layer('ortofotos','IMAGERY')).visible).toBe(true);
    expect(defaultRasterState(layer('lneg-rock-types','GEOLOGY'),true).opacity).toBe(.65);
  });
  it('retains the published rock-type raster alongside geological sheets',()=>{
    const published=[layer('lneg-geological-sheets','GEOLOGY'),layer('lneg-rock-types','GEOLOGY')];
    expect(workspaceRasterLayers(published).map(item=>item.id)).toEqual(['lneg-geological-sheets','lneg-rock-types']);
  });
  it('moves existing Rock types beside LNEG while retaining every layer setting',()=>{
    const states=[
      {id:'lneg-rock-types',visible:true,opacity:0.42},
      {id:'discovery-elevation',visible:false,opacity:1},
      {id:'lneg-geological-sheets',visible:false,opacity:0.7},
      {id:'discovery-slope',visible:true,opacity:0.8},
      {id:'ortofotos',visible:true,opacity:1},
    ];
    expect(adjacentGeologyStates(states)).toEqual([states[1],states[2],states[0],states[3],states[4]]);
    expect(adjacentGeologyStates(states.slice(0,2))).toEqual(states.slice(0,2));
    expect(adjacentGeologyStates(adjacentGeologyStates(states))).toEqual(adjacentGeologyStates(states));
  });
  it('saves visible national orthophotos alongside vectors and selected trails',()=>{
    const catalog={sources:[{sourceId:'vector',role:'VECTOR_BASEMAP'},
      {sourceId:'ortofotos',role:'IMAGERY_BASEMAP'},{sourceId:'trails',role:'TRAIL_OVERLAY'},
      {sourceId:'analysis',role:'ANALYSIS'}]} as any;
    expect(workspaceOfflineSourceIds(catalog,[layer('ortofotos','IMAGERY')],true)).toEqual(['vector','ortofotos','trails']);
    expect(workspaceOfflineSourceIds(catalog,[],false)).toEqual(['vector']);
  });
  it('omits retired LiDAR products from existing live and saved catalogs',()=>{
    const published=[
      layer('discovery-elevation','ELEVATION'),layer('discovery-slope','SLOPE'),
      layer('discovery-hillshade','HILLSHADE'),layer('lidar-source-coverage','COVERAGE'),
      layer('discovery-imagery','IMAGERY'),
    ];
    const visible=workspaceRasterLayers(published,undefined,'source-a');
    expect(visible.map(item=>item.id)).toEqual(['discovery-imagery']);
    expect(defaultRasterState(visible[0]!).visible).toBe(false);
  });
  it('selects configured contour roles and excludes analysis terrain from renderer residency',()=>{
    const catalog={schemaVersion:4,catalogVersion:'test',sources:[
      {sourceId:'base',role:'VECTOR_BASEMAP'},{sourceId:'dem',role:'LIDAR_DEM'},
      {sourceId:'slope',role:'LIDAR_SLOPE'},{sourceId:'contours',role:'LIDAR_CONTOURS'},
      {sourceId:'analysis-only',role:'ANALYSIS'},
    ]} as any;
    expect(workspaceDisplayCatalog(catalog).sources.map((source:any)=>source.sourceId)).toEqual(['base','contours']);
  });
});

import {describe,expect,it} from 'vitest';
import type {MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {adjacentGeologyStates,defaultRasterState,workspaceDisplayCatalog,workspaceOfflineSourceIds,workspaceRasterLayers} from '../src/workspace-map-layers.js';

const layer=(id:string,kind:MapLayerDescriptor['kind']):MapLayerDescriptor=>({
  id,title:id,kind,modality:kind==='IMAGERY'?'VISUAL':'LIDAR',revision:'1',availability:'READY',
  minimumZoom:0,maximumZoom:18,tiles:`/tiles/${id}/{z}/{x}/{y}.png`,legend:[],sources:[],
  sourcesTruncated:false,cells:[],footprint:null,offlineAllowed:true,delivery:'IMMUTABLE',
  provider:{title:'RockDev',attribution:'RockDev',url:'https://example.test/',note:'Fixture'},
});

describe('workspace LiDAR layers',()=>{
  it('carries the actual DGT source revision into the raster cache boundary',()=>{
    const source={sourceId:'ortofotos',sourceVersion:'2026-10-review-2',kind:'RASTER_PMTILES',title:'DGT',
      minimumZoom:0,maximumZoom:19,tileSize:256,archiveUrl:'https://example.test/dgt.pmtiles',
      attribution:{text:'DGT',url:'https://example.test'}};
    expect(workspaceRasterLayers([],{sources:[source]} as never)[0]?.revision).toBe(source.sourceVersion);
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
  it('excludes analysis and retired terrain sources from renderer residency',()=>{
    const catalog={schemaVersion:4,catalogVersion:'test',sources:[
      {sourceId:'base',role:'VECTOR_BASEMAP'},{sourceId:'dem',role:'LIDAR_DEM'},
      {sourceId:'slope',role:'LIDAR_SLOPE'},{sourceId:'contours',role:'LIDAR_CONTOURS'},
      {sourceId:'analysis-only',role:'ANALYSIS'},
    ]} as any;
    expect(workspaceDisplayCatalog(catalog).sources.map((source:any)=>source.sourceId)).toEqual(['base']);
  });
});

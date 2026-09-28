import {describe,expect,it} from 'vitest';
import type {MapLayerDescriptor} from '@topomare/rockdev-contracts';
import {defaultRasterState,workspaceDisplayCatalog,workspaceOfflineSourceIds,workspaceRasterLayers} from '../src/workspace-map-layers.js';

const layer=(id:string,kind:MapLayerDescriptor['kind']):MapLayerDescriptor=>({
  id,title:id,kind,modality:kind==='IMAGERY'?'VISUAL':'LIDAR',revision:'1',availability:'READY',
  minimumZoom:0,maximumZoom:18,tiles:`/tiles/${id}/{z}/{x}/{y}.png`,legend:[],sources:[],
  sourcesTruncated:false,cells:[],footprint:null,offlineAllowed:true,delivery:'IMMUTABLE',
  provider:{title:'RockDev',attribution:'RockDev',url:'https://example.test/',note:'Fixture'},
});

describe('workspace LiDAR layers',()=>{
  it('saves visible national orthophotos alongside vectors and selected trails',()=>{
    const catalog={sources:[{sourceId:'vector',role:'VECTOR_BASEMAP'},
      {sourceId:'ortofotos',role:'IMAGERY_BASEMAP'},{sourceId:'trails',role:'TRAIL_OVERLAY'},
      {sourceId:'analysis',role:'ANALYSIS'}]} as any;
    expect(workspaceOfflineSourceIds(catalog,[layer('ortofotos','IMAGERY')],true)).toEqual(['vector','ortofotos','trails']);
    expect(workspaceOfflineSourceIds(catalog,[],false)).toEqual(['vector']);
  });
  it('exposes every published derived LiDAR product but keeps it off initially',()=>{
    const published=[
      layer('discovery-elevation','ELEVATION'),layer('discovery-slope','SLOPE'),
      layer('discovery-hillshade','HILLSHADE'),layer('lidar-source-coverage','COVERAGE'),
      layer('discovery-imagery','IMAGERY'),
    ];
    const visible=workspaceRasterLayers(published,undefined,'source-a');
    expect(visible.map(item=>item.id)).toEqual(published.map(item=>item.id));
    expect(visible.slice(0,4).every(item=>defaultRasterState(item).visible===false)).toBe(true);
  });
  it('retains derived elevation, slope and contour catalog sources for map rendering',()=>{
    const catalog={schemaVersion:4,catalogVersion:'test',sources:[
      {sourceId:'base',role:'VECTOR_BASEMAP'},{sourceId:'dem',role:'LIDAR_DEM'},
      {sourceId:'slope',role:'LIDAR_SLOPE'},{sourceId:'contours',role:'LIDAR_CONTOURS'},
      {sourceId:'analysis-only',role:'ANALYSIS'},
    ]} as any;
    expect(workspaceDisplayCatalog(catalog).sources.map((source:any)=>source.sourceId)).toEqual(['base','dem','slope','contours']);
  });
});

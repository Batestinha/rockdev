import {beforeEach,describe,it,expect,vi} from 'vitest';
import Pbf from 'pbf';
import {loadOsmSceneFeatures} from '../src/osm-overlay-features.js';
import {isOsmRoad,osmRoadStyle} from '../src/osm-roads.js';
import {parseOsmLayerPreferences} from '../src/osm-layer-preferences.js';
import {mapAnnotationLayers,DEFAULT_MAP_ANNOTATIONS} from '../src/map-annotations.js';
const {getZxy}=vi.hoisted(()=>({getZxy:vi.fn()}));
vi.mock('../src/offline-pmtiles.js',()=>({openPersistentPmtiles:()=>({getZxy})}));
function roadTile(){
  const p=new Pbf(),kinds=['highway','major_road','minor_road','path','rail'];
  p.writeMessage(3,(_,layer)=>{
    layer.writeStringField(1,'roads');layer.writeStringField(3,'kind');layer.writeStringField(3,'name');
    kinds.forEach(kind=>layer.writeMessage(4,(_,value)=>value.writeStringField(1,kind),null));
    layer.writeMessage(4,(_,value)=>value.writeStringField(1,'Owned road fixture'),null);
    kinds.forEach((_,i)=>layer.writeMessage(2,(_,feature)=>{
      feature.writeVarintField(1,i+1);feature.writePackedVarint(2,[0,i,1,kinds.length]);feature.writeVarintField(3,2);
      feature.writePackedVarint(4,[9,4096,4096,10,2,0]);
    },null));
    layer.writeVarintField(5,4096);layer.writeVarintField(15,2);
  },null);return p.finish().slice().buffer;
}
const catalog={sources:[{kind:'VECTOR_PMTILES',role:'VECTOR_BASEMAP',vectorSchema:'PROTOMAPS',maximumZoom:0,sourceId:'owned',sourceVersion:'1',archiveUrl:'/owned.pmtiles'}]} as never;
const view={west:-1,east:1,south:-1,north:1,zoom:17};
beforeEach(()=>{vi.clearAllMocks();getZxy.mockResolvedValue({data:roadTile()});});
describe('independent OSM roads across renderers',()=>{
  it('migrates old saved preferences without losing trails or POIs',()=>{
    expect(parseOsmLayerPreferences('{"trails":false,"pois":true}')).toEqual({names:true,roads:false,trails:false,viaFerratas:false,pois:true});
    expect(parseOsmLayerPreferences('{"roads":true,"trails":false,"pois":false}')).toEqual({names:true,roads:true,trails:false,viaFerratas:false,pois:false});
    expect(parseOsmLayerPreferences('bad')).toEqual({names:true,roads:true,trails:true,viaFerratas:true,pois:true});
    expect(parseOsmLayerPreferences('null')).toEqual({names:true,roads:true,trails:true,viaFerratas:true,pois:true});
    expect(parseOsmLayerPreferences('{"trails":false,"viaFerratas":true}')).toMatchObject({trails:false,viaFerratas:true});
  });
  it('classifies only actual roads, without enabling paths, rail or ferry lines',()=>{
    for(const kind of ['highway','major_road','minor_road'])expect(isOsmRoad({kind})).toBe(true);
    for(const kind of ['path','rail','ferry','aerialway','pier','aeroway','unknown'])expect(isOsmRoad({kind})).toBe(false);
    expect(osmRoadStyle({kind:'highway'}).width).toBeGreaterThan(osmRoadStyle({kind:'minor_road'}).width);
  });
  it('reads road geometry with names and POIs off, and keeps the road/name identities distinct',async()=>{
    const result=await loadOsmSceneFeatures(catalog,view,[],{roads:true,names:true,pois:false,buildings:false},new AbortController().signal);
    const roads=result.features.filter(feature=>feature.kind==='ROAD'),labels=result.features.filter(feature=>feature.kind==='LABEL');
    expect(roads).toHaveLength(3);expect(labels).toHaveLength(5);
    expect(new Set(result.features.map(feature=>feature.key)).size).toBe(8);
    expect(roads.every(feature=>feature.geometry.type==='LineString')).toBe(true);
  });
  it('does not fetch a source solely for disabled roads or below road visibility zoom',async()=>{
    const preferences={roads:false,names:false,pois:false,buildings:false};
    expect((await loadOsmSceneFeatures(catalog,view,[],preferences,new AbortController().signal)).features).toEqual([]);
    expect((await loadOsmSceneFeatures(catalog,{...view,zoom:5},[],{...preferences,roads:true},new AbortController().signal)).features).toEqual([]);
    expect(getZxy).not.toHaveBeenCalled();
  });
  it('turns MapLibre road fill and casing on/off independently of labels and POIs',()=>{
    const layers=mapAnnotationLayers(catalog,{...DEFAULT_MAP_ANNOTATIONS,roadsEnabled:true,namesEnabled:false,poisEnabled:false});
    const roads=layers.filter(layer=>layer.id.endsWith('roads-fill')||layer.id.endsWith('roads-casing'));
    expect(roads).toHaveLength(2);expect(roads.every(layer=>layer.layout?.visibility==='visible')).toBe(true);
    expect(layers.find(layer=>layer.id.endsWith('street-names'))?.layout?.visibility).toBe('none');
    expect(mapAnnotationLayers(catalog,{...DEFAULT_MAP_ANNOTATIONS,roadsEnabled:false}).find(layer=>layer.id.endsWith('roads-fill'))?.layout?.visibility).toBe('none');
  });
});

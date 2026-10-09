import {describe,expect,it} from 'vitest';
import {migrateUnderlays,readUnderlays,UNDERLAY_STORAGE_KEYS,readMapAppearance,applySavedPackBasemap,presentWorkspaceMap,TOPO_CONTOUR_SOURCE} from '../src/map-presentation.js';
import type {WorkspaceMapProps} from '../src/workspace-map-types.js';
describe('versioned map presentation migration',()=>{
  it('defaults to three ordered underlays with full-opacity orthophotos only in 2D',()=>{
    expect(migrateUnderlays([])).toEqual([{id:'lneg-rock-types',visible:false,opacity:.65},{id:'lneg-geological-sheets',visible:false,opacity:.65},{id:'ortofotos',visible:true,opacity:1}]);
    expect(migrateUnderlays([],true).every(state=>!state.visible)).toBe(true);
  });
  it('merges visibility by OR and preserves the topmost enabled image opacity and position',()=>{
    const saved=[{id:'discovery-imagery',visible:false,opacity:.2},{id:'lneg-geological-sheets',visible:true,opacity:.3},
      {id:'ortofotos',visible:true,opacity:.8},{id:'lneg-rock-types',visible:false,opacity:.4}];
    expect(migrateUnderlays(saved)).toEqual([saved[1],saved[2],saved[3]]);
    saved[0]!.visible=true;
    expect(migrateUnderlays(saved)).toEqual([{id:'ortofotos',visible:true,opacity:.2},saved[1],saved[3]]);
  });
  it('backs up old preferences verbatim and keeps 2D and 3D independent',()=>{
    const values=new Map<string,string>([['rockdev-map-layers-v2',JSON.stringify([{id:'discovery-imagery',visible:true,opacity:.7}])],
      ['rockdev-map-layers-3d-v1',JSON.stringify([{id:'ortofotos',visible:false,opacity:.4}])]]);
    const storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>{values.set(key,value);}};
    expect(readUnderlays(storage).find(state=>state.id==='ortofotos')).toEqual({id:'ortofotos',visible:true,opacity:.7});
    expect(readUnderlays(storage,true).find(state=>state.id==='ortofotos')).toEqual({id:'ortofotos',visible:false,opacity:.4});
    expect(JSON.parse(values.get(UNDERLAY_STORAGE_KEYS.twoD+':legacy-backup')!).raw).toBe(values.get('rockdev-map-layers-v2'));
  });
  it('keeps Topographic the default and separate approach preferences for 2D and 3D',()=>{
    expect(readMapAppearance({getItem:()=>null})).toEqual({twoD:{basemap:'TOPOGRAPHIC',approaches:true},threeD:{approaches:true}});
    expect(readMapAppearance({getItem:()=>'{"twoD":{"basemap":"PLAIN","approaches":false}}'})).toEqual({twoD:{basemap:'PLAIN',approaches:false},threeD:{approaches:true}});
  });
  it('mounts the saved v11 basemap without altering overlays, 3D or older-pack preferences',()=>{
    const current=readMapAppearance({getItem:()=>null});
    const saved=applySavedPackBasemap(current,'PLAIN');
    expect(saved.twoD).toEqual({basemap:'PLAIN',approaches:true});expect(saved.threeD).toBe(current.threeD);
    expect(applySavedPackBasemap(current,undefined)).toBe(current);
    expect(applySavedPackBasemap(saved,'PLAIN')).toBe(saved);
  });
  it('derives the same overlay stack for every renderer without hiding an active editor',()=>{
    const props={presentation:{basemap:'TOPOGRAPHIC',underlays:[],overlays:{roads:false,trails:true,pois:false,approaches:false,scanCoverage:true}},
      mapCatalog:{sources:[{sourceId:'trails',role:'TRAIL_OVERLAY'},{sourceId:TOPO_CONTOUR_SOURCE,role:'LIDAR_CONTOURS'}]},accessOverlay:{sectorId:'a'}} as unknown as WorkspaceMapProps;
    expect(presentWorkspaceMap(props)).toMatchObject({roadsEnabled:false,poisEnabled:false,showScanCoverage:true,hillshadeEnabled:true,overlaySourceIds:['trails',TOPO_CONTOUR_SOURCE]});
    expect(presentWorkspaceMap(props).accessOverlay).toBeUndefined();
    expect(presentWorkspaceMap({...props,approachDraft:{} as never}).accessOverlay).toBe(props.accessOverlay);
  });
});

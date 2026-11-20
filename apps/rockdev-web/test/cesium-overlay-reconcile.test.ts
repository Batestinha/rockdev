import {afterEach,describe,expect,it,vi} from 'vitest';
import {Event as CesiumEvent,Color,JulianDate,Cartographic,ClassificationType} from 'cesium';
import {CesiumSceneOverlays} from '../src/cesium-scene-overlays.js';
import type {OsmSceneFeature} from '../src/osm-overlay-features.js';
import {outdoorWayFacts,outdoorDashMask} from '@topomare/rockexplorer/map/vocabulary';
afterEach(()=>{vi.useRealTimers();vi.unstubAllGlobals();});
function setup(){
  vi.useFakeTimers();vi.stubGlobal('window',new EventTarget());vi.stubGlobal('document',Object.assign(new EventTarget(),{
    hidden:false,fonts:{load:async()=>[]},createElement:()=>({getContext:()=>null})}));
  const viewer={canvas:new EventTarget(),isDestroyed:()=>false,useDefaultRenderLoop:true,
    scene:{postUpdate:new CesiumEvent(),preRender:new CesiumEvent(),requestRender:vi.fn()},creditDisplay:{addStaticCredit:vi.fn(),removeStaticCredit:vi.fn()},
    dataSources:{add:vi.fn(async()=>{}),remove:vi.fn()},camera:{moveStart:new CesiumEvent(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0}};
  return {viewer,overlays:new CesiumSceneOverlays(viewer as never,()=>125)};
}
const features=(count:number):OsmSceneFeature[]=>Array.from({length:count},(_,i)=>({key:String(i),kind:'LABEL',
  geometry:{type:'Point',coordinates:[-9+i*.00001,39]},properties:{name:'City street '+i}}));
describe('incremental OSM entities',()=>{
  it('preserves every followed vertex and dashes only shared connector ranges',()=>{
    const {overlays}=setup(),onPaths=vi.fn(),time=JulianDate.now();
    vi.spyOn(overlays as unknown as {glyph:()=>HTMLCanvasElement},'glyph').mockReturnValue({} as HTMLCanvasElement);
    const coordinates:[number,number][]=[[-9,38],[-8.9999,38],[-8.9999,38.00003],[-8.99995,38.00003],[-8.9999,38.0001]];
    const choices=[{approachId:'a',pathId:'p',name:'Route',preferred:false,preferenceTier:null}];
    const accessOverlay={sectorId:'s',parkings:[],onParking:vi.fn(),onPaths,lines:[{lineId:'route',coordinates,connectorRanges:[[0,1]],preferred:false,choices}]};
    try{
      overlays.sync({hierarchyPlaces:[],accessOverlay} as never,{west:-10,east:-8,south:37,north:39,zoom:18});
      const connector=overlays.data.entities.getById('access:route:0')!,followed=overlays.data.entities.getById('access:route:1')!;
      expect(connector.polyline!.material!.getValue(time).dashPattern).toBe(outdoorDashMask([1,2]));
      expect(followed.polyline!.material!.getValue(time).dashPattern).toBeUndefined();
      const points=(followed.polyline!.positions!.getValue(time) as import('cesium').Cartesian3[]).map(point=>Cartographic.fromCartesian(point));
      expect(points).toHaveLength(4);
      points.forEach((point,i)=>{expect(point.longitude*180/Math.PI).toBeCloseTo(coordinates[i+1]![0],10);expect(point.latitude*180/Math.PI).toBeCloseTo(coordinates[i+1]![1],10);});
      overlays.action([{id:connector}])?.run();expect(onPaths).toHaveBeenCalledExactlyOnceWith(choices);
    }finally{overlays.destroy();}
  });
  it('draws a preferred walk above every other approach line where walks share a stretch',()=>{
    const {overlays}=setup(),time=JulianDate.now();
    vi.spyOn(overlays as unknown as {glyph:()=>HTMLCanvasElement},'glyph').mockReturnValue({} as HTMLCanvasElement);
    const coordinates:[number,number][]=[[-9,38],[-8.9999,38],[-8.9998,38]];
    const choice=(approachId:string,preferred:boolean)=>[{approachId,pathId:approachId+'-path',name:approachId,preferred,preferenceTier:preferred?1:null}];
    // Overlay order would otherwise decide: the preferred line comes first here, the other one is drawn after it.
    const accessOverlay={sectorId:'s',parkings:[],onParking:vi.fn(),onPaths:vi.fn(),lines:[
      {lineId:'preferred',coordinates,preferred:true,choices:choice('preferred',true)},{lineId:'other',coordinates,preferred:false,choices:choice('other',false)}]};
    try{
      overlays.sync({hierarchyPlaces:[],accessOverlay} as never,{west:-10,east:-8,south:37,north:39,zoom:18});
      const z=(id:string)=>overlays.data.entities.getById(id)!.polyline!.zIndex!.getValue(time) as number;
      const preferred=['access:preferred:0:halo','access:preferred:0','access:preferred:0:centre'].map(z),other=['access:other:0:halo','access:other:0'].map(z);
      expect(Math.min(...preferred)).toBeGreaterThan(Math.max(...other));
      expect(preferred).toEqual([...preferred].sort((a,b)=>a-b));
    }finally{overlays.destroy();}
  });
  it('shows only the selected candidate polygon, preserving holes and clustered markers',()=>{
    const {overlays}=setup(),onDetectorCandidateSelect=vi.fn();
    // Artwork rasterization needs a browser canvas; exercise real Cesium entities and clustering here.
    vi.spyOn(overlays as unknown as {image:()=>HTMLCanvasElement},'image').mockReturnValue({} as HTMLCanvasElement);
    const footprint={type:'Polygon',coordinates:[
      [[-9.002,38.998],[-8.998,38.998],[-8.998,39.002],[-9.002,39.002],[-9.002,38.998]],
      [[-9.0002,38.9998],[-9.0002,39.0002],[-8.9998,39.0002],[-8.9998,38.9998],[-9.0002,38.9998]],
    ]};
    const candidates=['one','two'].map(candidateId=>({candidateId,candidateKind:'SCOUTING_AREA',areaType:'EXPOSED_BEDROCK',
      status:'UNREVIEWED',score:.9,modalities:[],location:{type:'Point',coordinates:[-9,39]},footprint}));
    const props={hierarchyPlaces:[],showDetectorCandidates:true,detectorCandidates:candidates,onDetectorCandidateSelect};
    const view={west:-9.01,east:-8.99,south:38.99,north:39.01,zoom:16};
    try{
      overlays.sync(props as never,view);
      expect(overlays.data.entities.values.filter(e=>e.billboard)).toHaveLength(1);
      expect(overlays.data.entities.values.filter(e=>e.id.startsWith('candidate-area:'))).toHaveLength(0);
      for(const candidate of candidates){
        overlays.sync({...props,selectedDetectorCandidateId:candidate.candidateId} as never,view);
        const entity=overlays.data.entities.getById('candidate-area:'+candidate.candidateId+':0');
        expect(entity?.polygon?.hierarchy?.getValue(JulianDate.now()).holes).toHaveLength(1);
        expect(overlays.data.entities.getById('candidate-area:'+(candidate.candidateId==='one'?'two':'one')+':0')).toBeUndefined();
        overlays.action([{id:entity}])?.run();expect(onDetectorCandidateSelect).toHaveBeenLastCalledWith(candidate.candidateId);
      }
      overlays.sync({...props,selectedDetectorCandidateId:'one'} as never,{...view,zoom:14});
      expect(overlays.data.entities.getById('candidate-area:one:0')?.polygon).toBeDefined();
      expect(overlays.data.entities.getById('candidate-area:two:0')).toBeUndefined();
      overlays.sync(props as never,{...view,zoom:20});
      expect(overlays.data.entities.values.filter(e=>e.id.startsWith('candidate-area:'))).toHaveLength(0);
      overlays.sync({...props,showDetectorCandidates:false} as never,view);
      expect(overlays.data.entities.values).toHaveLength(0);
    }finally{overlays.destroy();}
  });
  it('shares outdoor difficulty, surface, visibility and full selection attributes',async()=>{
    const {overlays}=setup(),onMapHits=vi.fn();overlays.setInteractionProps({onMapHits} as never);
    const feature:OsmSceneFeature={key:'outdoor-trail',kind:'TRAIL',geometry:{type:'LineString',coordinates:[[-9,39],[-9.001,39.001]]},
      properties:{highway:'path',surface:'asphalt',sac_scale:'mountain_hiking',trail_visibility:'bad',access:'private',osmWayId:123,name:'Owned path'}};
    const pending=overlays.syncOsm([feature],{onMapHits} as never);await vi.runAllTimersAsync();await pending;
    const fill=overlays.osm.entities.getById('osm:outdoor-trail')!,casing=overlays.osm.entities.getById('osm:outdoor-trail:casing')!;
    const facts=outdoorWayFacts(feature.properties),time=JulianDate.now();
    expect(fill.polyline?.material?.getValue(time)).toMatchObject({color:Color.fromCssColorString(facts.color),dashPattern:outdoorDashMask(facts.dash)});
    expect(casing.polyline?.material?.getValue(time).color).toEqual(Color.fromCssColorString(facts.casing));
    const halo=overlays.osm.entities.getById('osm:outdoor-trail:halo')!;
    for(const entity of [fill,casing,halo]){
      expect(entity.polyline?.classificationType?.getValue(time)).toBe(ClassificationType.BOTH);
      expect(entity.polyline?.clampToGround?.getValue(time)).toBe(true);
      expect(entity.polyline?.material?.getValue(time).dashLength).toBe(fill.polyline?.material?.getValue(time).dashLength);
      expect(entity.polyline?.material?.getValue(time).dashPattern).toBe(fill.polyline?.material?.getValue(time).dashPattern);
    }
    expect(fill.polyline?.zIndex?.getValue()).toBeGreaterThan(casing.polyline?.zIndex?.getValue());
    overlays.action([{id:fill},{id:casing}])?.run();
    expect(onMapHits.mock.calls[0]![0].hits).toHaveLength(1);
    expect(JSON.stringify(onMapHits.mock.calls[0]![0].hits)).toContain('mountain_hiking');
    overlays.destroy();
  });
  it('updates Cesium footprint fills, strokes and current highlights in the retained viewer',()=>{
    const {overlays,viewer}=setup(),geometry={type:'Polygon',coordinates:[[[-9,39],[-8.99,39],[-8.99,39.01],[-9,39]]]},time=JulianDate.now();
    const props={hierarchyPlaces:[],containerFootprints:[{place:{placeId:'s',name:'Sector',kind:'SECTOR',footprint:geometry},active:true,interactive:false}]};
    const view={west:-10,east:-8,south:38,north:40,zoom:15};
    overlays.sync(props as never,view);
    const sources=viewer.dataSources.add.mock.calls.length;
    overlays.sync({...props,containerColors:{REGION:'#123456',AREA:'#654321',SECTOR:'#ABCDEF'}} as never,view);
    expect(overlays.data.entities.getById('footprint:s:0')?.polygon?.material?.getValue(time).color).toEqual(Color.fromCssColorString('#ABCDEF').withAlpha(.12));
    expect(overlays.boundaries.entities.getById('footprint:s:0:edge:0')?.polyline?.material?.getValue(time).color).toEqual(Color.fromCssColorString('#ABCDEF'));
    overlays.highlight({kind:'PLACE',objectType:'SECTOR',geometry} as never);
    expect(overlays.highlightData.entities.getById('highlight:0:0')?.polygon?.material?.getValue(time).color).toEqual(Color.fromCssColorString('#ABCDEF').withAlpha(.12));
    expect(viewer.dataSources.add).toHaveBeenCalledTimes(sources);overlays.destroy();
  });
  it('draws a boundary once heights arrive and leaves it alone while they stay put',async()=>{
    vi.useFakeTimers();
    try{
      const {overlays}=setup(),geometry={type:'Polygon',coordinates:[[[-9,39],[-8.99,39],[-8.99,39.01],[-9,39]]]};
      overlays.sync({hierarchyPlaces:[],containerFootprints:[{place:{placeId:'S',name:'S',kind:'SECTOR',footprint:geometry,lifecycle:'DEVELOPMENT_STARTED'},active:true,interactive:false}]} as never,{west:-10,east:-8,south:38,north:40,zoom:15});
      const line=overlays.boundaries.entities.getById('footprint:S:0:edge:0')!.polyline!,time=JulianDate.now();
      await vi.advanceTimersByTimeAsync(30000);
      const drawn=line.positions;expect((drawn!.getValue(time) as unknown[]).length).toBeGreaterThan(3);
      overlays.refineHeights();await vi.advanceTimersByTimeAsync(30000);
      expect(line.positions).toBe(drawn);
    }finally{vi.useRealTimers();}
  });
  it('draws a boundary while its surface samples keep trickling in',async()=>{
    // Anchors sample in idle slices, one every few hundred milliseconds. Each sample used to restart the 500 ms
    // first-draw wait, so a boundary whose samples kept arriving was never drawn (live 3D cliffs, 2026-11-10).
    vi.useFakeTimers();
    try{
      const {overlays}=setup(),geometry={type:'Polygon',coordinates:[[[-9,39],[-8.99,39],[-8.99,39.01],[-9,39]]]};
      overlays.sync({hierarchyPlaces:[],containerFootprints:[{place:{placeId:'S',name:'S',kind:'SECTOR',footprint:geometry,lifecycle:'DEVELOPMENT_STARTED'},active:true,interactive:false}]} as never,{west:-10,east:-8,south:38,north:40,zoom:15});
      const line=overlays.boundaries.entities.getById('footprint:S:0:edge:0')!.polyline!,time=JulianDate.now();
      const scheduled=(overlays as unknown as {scheduleBoundaryRefresh():void});
      for(let i=0;i<10;i++){scheduled.scheduleBoundaryRefresh();await vi.advanceTimersByTimeAsync(200);}
      expect((line.positions?.getValue(time) as unknown[]|undefined)?.length??0).toBeGreaterThan(3);
    }finally{vi.useRealTimers();}
  });
  it('keeps an unchanged place boundary between syncs and removes it when it leaves',()=>{
    const {overlays}=setup(),geometry={type:'Polygon',coordinates:[[[-9,39],[-8.99,39],[-8.99,39.01],[-9,39]]]};
    const view={west:-10,east:-8,south:38,north:40,zoom:15};
    const footprints=[{place:{placeId:'S',name:'S',kind:'SECTOR',footprint:geometry,lifecycle:'DEVELOPMENT_STARTED'},active:true,interactive:false}];
    overlays.sync({hierarchyPlaces:[],containerFootprints:footprints} as never,view);
    const first=overlays.boundaries.entities.getById('footprint:S:0:edge:0');expect(first).toBeDefined();
    overlays.sync({hierarchyPlaces:[],containerFootprints:footprints} as never,view);
    expect(overlays.boundaries.entities.getById('footprint:S:0:edge:0')).toBe(first);
    overlays.sync({hierarchyPlaces:[],containerFootprints:[]} as never,view);
    expect(overlays.boundaries.entities.getById('footprint:S:0:edge:0')).toBeUndefined();
  });
  it('keeps level-specific ground fills, cased outlines, ordering and a single sibling hit',()=>{
    const {overlays}=setup(),onMapHits=vi.fn(),geometry={type:'Polygon',coordinates:[[[-9,39],[-8.99,39],[-8.99,39.01],[-9,39]]]};
    const containerFootprints=['REGION','AREA','SECTOR'].map((kind,i)=>({place:{placeId:kind,name:kind,kind,footprint:geometry,lifecycle:'DEVELOPMENT_STARTED'},active:i===2,interactive:i===1}));
    overlays.sync({hierarchyPlaces:[],containerFootprints,onMapHits} as never,{west:-10,east:-8,south:38,north:40,zoom:15});
    const time=JulianDate.now();
    for(const [kind,hex,order,active] of [['REGION','#A855F7',0,false],['AREA','#22D3EE',10,false],['SECTOR','#F4511E',22,true]] as const){
      const fill=overlays.data.entities.getById('footprint:'+kind+':0')?.polygon!,edge=overlays.boundaries.entities.getById('footprint:'+kind+':0:edge:0')?.polyline!;
      expect(fill.material?.getValue(time).color).toEqual(Color.fromCssColorString(hex).withAlpha(active?.12:.035));
      expect(fill.zIndex?.getValue()).toBe(order);expect(edge.clampToGround).toBeUndefined();expect(edge.depthFailMaterial).toBeDefined();
      expect(edge.width?.getValue()).toBe((active?3:1.5)+2);
      expect(edge.material?.getValue(time)).toMatchObject({color:Color.fromCssColorString(hex),outlineColor:Color.fromCssColorString('#172B36'),outlineWidth:1});
    }
    const body=overlays.data.entities.getById('footprint:AREA:0'),edge=overlays.boundaries.entities.getById('footprint:AREA:0:edge:0');
    overlays.action([{id:body},{id:edge}])?.run();
    expect(onMapHits.mock.calls[0]![0].hits.map((hit:{key:string})=>hit.key)).toEqual(['place:AREA']);
    expect(overlays.action([{id:overlays.data.entities.getById('footprint:REGION:0')}])).toBeUndefined();
    overlays.highlight({key:'place:AREA',id:'AREA',name:'Area',kind:'PLACE',objectType:'AREA',geometry} as never);
    expect(overlays.highlightData.entities.getById('highlight:0:0')?.polygon?.material?.getValue(time).color).toEqual(Color.fromCssColorString('#22D3EE').withAlpha(.12));
    overlays.destroy();
  });
  it('collects all native picks including clustered entity arrays without duplicate casing hits',async()=>{
    const {overlays,viewer}=setup(),onMapHits=vi.fn();
    overlays.setInteractionProps({onMapHits} as never);
    const roads:OsmSceneFeature[]=[1,2].map(id=>({key:'road'+id,kind:'ROAD',geometry:{type:'LineString',coordinates:[[-9,39],[-9.001,39.001]]},
      properties:{kind:'major_road',osmWayId:id,name:'Road '+id}}));
    const pending=overlays.syncOsm(roads,{onMapHits} as never);await vi.runAllTimersAsync();await pending;
    const one=overlays.osm.entities.getById('osm:road1'),casing=overlays.osm.entities.getById('osm:road1:casing'),two=overlays.osm.entities.getById('osm:road2');
    overlays.action([{id:one},{id:casing},{id:[one,two]}])?.run();
    expect(onMapHits).toHaveBeenCalledOnce();expect(onMapHits.mock.calls[0]![0].hits.map((hit:{key:string})=>hit.key)).toEqual(['osm:way:1','osm:way:2']);
    const latest=vi.fn();overlays.setInteractionProps({onMapHits:latest} as never);
    overlays.action(Array.from({length:64},()=>({id:one})))?.run();
    expect(latest.mock.calls[0]![0].truncated).toBe(true);expect(onMapHits).toHaveBeenCalledOnce();
    expect(viewer.scene.requestRender).toHaveBeenCalled();overlays.destroy();
  });
  it('retains and removes road fill/casing together without replacing unchanged geometry',async()=>{
    const {overlays}=setup();const road:OsmSceneFeature={key:'road',kind:'ROAD',geometry:{type:'LineString',coordinates:[[-9,39],[-9.001,39.001]]},properties:{kind:'major_road'}};
    const initial=overlays.syncOsm([road],{} as never);await vi.runAllTimersAsync();await initial;
    const fill=overlays.osm.entities.getById('osm:road');expect(fill?.polyline).toBeDefined();
    const casing=overlays.osm.entities.getById('osm:road:casing');expect(casing?.polyline).toBeDefined();
    expect(fill?.polyline?.zIndex?.getValue()).toBeGreaterThan(casing?.polyline?.zIndex?.getValue());
    const same=overlays.syncOsm([road],{} as never);await vi.runAllTimersAsync();await same;
    expect(overlays.osm.entities.getById('osm:road')).toBe(fill);
    overlays.setRoadsVisible(false);expect(fill?.show).toBe(false);expect(casing?.show).toBe(false);
    // No decode/network refresh is needed to switch an existing road off/on.
    overlays.setRoadsVisible(true);expect(fill?.show).toBe(true);expect(casing?.show).toBe(true);
    const hidden=overlays.syncOsm([],{} as never);await vi.runAllTimersAsync();await hidden;
    expect(overlays.osm.entities.values).toHaveLength(0);overlays.destroy();
  });
  it('bounds dense batches, preserves unchanged entity identity, and removes stale entities',async()=>{
    const {overlays,viewer}=setup(),source=overlays.osm.entities,input=features(1800);
    const first=overlays.syncOsm(input,{} as never);await vi.advanceTimersByTimeAsync(16);
    expect(source.values.length).toBeGreaterThan(0);expect(source.values.length).toBeLessThanOrEqual(24);
    viewer.canvas.dispatchEvent(new Event('pointerdown'));const partial=source.values.length;
    await vi.advanceTimersByTimeAsync(1000);expect(source.values.length).toBe(partial);
    window.dispatchEvent(new Event('pointerup'));await vi.runAllTimersAsync();await first;expect(source.values).toHaveLength(1800);
    const retained=source.getById('osm:1'),changed=source.getById('osm:2');
    const next=input.slice(1);next[1]={...next[1]!,properties:{name:'Renamed'}};
    const refresh=overlays.syncOsm(next,{} as never);await vi.runAllTimersAsync();await refresh;
    expect(source.values).toHaveLength(1799);expect(source.getById('osm:0')).toBeUndefined();
    expect(source.getById('osm:1')).toBe(retained);expect(source.getById('osm:2')).not.toBe(changed);
    overlays.destroy();expect(vi.getTimerCount()).toBe(0);
  });
  it('latest viewport supersedes pending batches and teardown cancels them',async()=>{
    const {overlays}=setup();const first=overlays.syncOsm(features(1800),{} as never),cancelled=expect(first).rejects.toThrow();
    await vi.advanceTimersByTimeAsync(16);const final=overlays.syncOsm(features(2),{} as never);
    await vi.runAllTimersAsync();await cancelled;await final;expect(overlays.osm.entities.values).toHaveLength(2);
    const pending=expect(overlays.syncOsm(features(1800),{} as never)).rejects.toThrow();overlays.destroy();await pending;
    expect(vi.getTimerCount()).toBe(0);
  });
  it('keeps attribution until the last old entity is removed and cancels stale view requests',async()=>{
    const {overlays,viewer}=setup(),initial=overlays.syncOsm(features(100),{} as never);
    await vi.runAllTimersAsync();await initial;
    const cleared=overlays.syncOsm([],{} as never);await vi.advanceTimersByTimeAsync(16);
    expect(overlays.osm.entities.values.length).toBeGreaterThan(0);
    expect(viewer.creditDisplay.removeStaticCredit).not.toHaveBeenCalled();
    await vi.runAllTimersAsync();await cleared;expect(viewer.creditDisplay.removeStaticCredit).toHaveBeenCalledOnce();
    const request=new AbortController(),pending=overlays.syncOsm(features(100),{} as never,request.signal);
    const cancelled=expect(pending).rejects.toThrow();request.abort();await cancelled;
    expect(overlays.osm.entities.values).toHaveLength(0);overlays.destroy();
  });
});

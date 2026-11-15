import {afterEach,describe,expect,it,vi} from 'vitest';
import {Event as CesiumEvent,JulianDate,Color} from 'cesium';
import {CesiumSceneOverlays} from '../src/cesium-scene-overlays.js';
import {googleThematicFeatures,GoogleThematicScene} from '../src/google-thematic-features.js';
import {updateThematicLayers} from '../src/map-thematic-layers.js';
import {thematicTileOutline,type ThematicFeature} from '../src/thematic-features.js';
const outer=[[-9,38],[-8,38],[-8,39],[-9,39],[-9,38]],hole=[[-8.9,38.1],[-8.9,38.2],[-8.8,38.2],[-8.8,38.1],[-8.9,38.1]];
const distanceLine:ThematicFeature={key:'distance-line',name:'Distance',color:'#e11d48',opacity:0,highlight:true,geometry:{type:'LineString',coordinates:[[-9,38],[-8,38],[-8,39]]}};
const feature:ThematicFeature={key:'area',name:'Area with hole',color:'#16a085',opacity:.2,highlight:false,geometry:{type:'Polygon',coordinates:[outer,hole]}};
afterEach(()=>{vi.unstubAllGlobals();});
describe('thematic geometry across native renderers',()=>{
  it('keeps dense native route views bounded without dropping a route or its picking identity',()=>{
    class Line extends EventTarget{constructor(readonly options:Record<string,unknown>){super();}remove(){}}
    const routes=Array.from({length:200},(_,i):ThematicFeature=>({key:'route-'+i,name:'Route '+i,color:'#08734b',opacity:1,highlight:false,
      geometry:{type:'LineString',coordinates:[[-9,38],[-8.5,38]]},authorityRoute:{} as never}));
    const picked=new Set<string>(),lines=googleThematicFeatures({AltitudeMode:{CLAMP_TO_GROUND:'ground'},Polyline3DInteractiveElement:Line} as never,
      routes,()=>{},(_event,route)=>picked.add(route.key));
    expect(lines.length).toBeLessThanOrEqual(6000);expect(lines.length).toBeGreaterThan(routes.length);
    for(const line of lines)line.dispatchEvent(new Event('gmp-click'));
    expect(picked.size).toBe(routes.length);
  });
  it('keeps authored trails separately selectable in Cesium and Google and removes them when toggled off',()=>{
    const trail:ThematicFeature={key:'rockdev-trail:one',name:'Authored ridge',color:'#ed7b1a',opacity:1,highlight:false,lineWidth:3,
      geometry:{type:'LineString',coordinates:[[-9,38],[-8.99,38.01]]},authoredTrail:{trailId:'10000000-0000-4000-8000-000000000001',name:'Authored ridge',revision:1,difficulty:'T4'}};
    class Line extends EventTarget{constructor(readonly options:Record<string,unknown>){super();}remove(){}}
    const chosen=vi.fn(),[line]=googleThematicFeatures({AltitudeMode:{CLAMP_TO_GROUND:'ground'},Polyline3DInteractiveElement:Line} as never,[trail],()=>undefined,chosen);
    line!.dispatchEvent(new Event('gmp-click'));expect(chosen).toHaveBeenCalledWith(expect.any(Event),trail);
    expect((line as unknown as Line).options).toMatchObject({strokeColor:trail.color,altitudeMode:'ground',strokeWidth:3});
    expect(Number((line as unknown as Line).options.zIndex)).toBeGreaterThan(22);
    vi.stubGlobal('window',new EventTarget());vi.stubGlobal('document',Object.assign(new EventTarget(),{hidden:false}));
    const viewer={canvas:new EventTarget(),isDestroyed:()=>false,useDefaultRenderLoop:true,
      scene:{postUpdate:new CesiumEvent(),requestRender:vi.fn()},creditDisplay:{addStaticCredit:vi.fn(),removeStaticCredit:vi.fn()},
      dataSources:{add:vi.fn(async()=>{}),remove:vi.fn()},camera:{moveStart:new CesiumEvent(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0}};
    const overlays=new CesiumSceneOverlays(viewer as never,()=>0),hits=vi.fn(),props={hierarchyPlaces:[],thematicFeatures:[trail],onMapHits:hits},viewport={west:-10,east:-7,south:37,north:40,zoom:12};
    overlays.setInteractionProps(props as never);overlays.sync(props as never,viewport);
    const entity=overlays.thematic.entities.getById('thematic:'+trail.key+':0');expect(entity?.polyline).toBeDefined();
    expect(entity!.polyline!.zIndex!.getValue()).toBeGreaterThan(4);
    overlays.action([{id:entity}])?.run();expect(hits.mock.calls[0]![0].hits[0]).toMatchObject({kind:'AUTHORED_TRAIL',id:trail.authoredTrail!.trailId});
    overlays.sync({...props,thematicFeatures:[]} as never,viewport);expect(overlays.thematic.entities.getById('thematic:'+trail.key+':0')).toBeUndefined();overlays.destroy();
  });
  it('removes tile clipping edges while keeping actual boundaries and holes',()=>{
    const points=(ring:number[][])=>ring.map(([x,y])=>({x:x!,y:y!}));
    const tile=points([[0,0],[4096,0],[4096,4096],[0,4096],[0,0]]);
    const hole=points([[1000,1000],[1000,2000],[2000,2000],[2000,1000],[1000,1000]]);
    const cut=points([[0,1000],[2000,1000],[2000,2000],[0,2000],[0,1000]]);
    const lines=thematicTileOutline([tile,hole,cut],4096,{z:4,x:7,y:6});
    expect(lines).toHaveLength(2);expect(lines[0]).toHaveLength(5);expect(lines[0]![0]).toEqual(lines[0]!.at(-1));
    expect(lines[1]).toHaveLength(4);expect(lines[1]![0]![0]).toBe(lines[1]!.at(-1)![0]);
    expect(lines[1]![0]).not.toEqual(lines[1]!.at(-1));
  });
  it('keeps holes in MapLibre and places thematic data between rasters and operational vectors',()=>{
    const layers=[{id:'base',type:'background'},{id:'rockdev-raster-ortofotos',type:'raster'},
      {id:'rockdev-overlay:roads',type:'line'},{id:'labels',type:'symbol'}];let data:GeoJSON.FeatureCollection|undefined;
    const source={setData:(value:GeoJSON.FeatureCollection)=>{data=value;}},sources=new Map<string,typeof source>();
    const map={getStyle:()=>({layers}),getSource:(id:string)=>sources.get(id),getLayer:(id:string)=>layers.find(l=>l.id===id),
      addSource:(id:string,value:{data:GeoJSON.FeatureCollection})=>{data=value.data;sources.set(id,source);},
      addLayer:(layer:typeof layers[number],before?:string)=>{layers.splice(before?layers.findIndex(l=>l.id===before):layers.length,0,layer);}};
    updateThematicLayers(map as never,[feature]);expect(data!.features[0]!.geometry).toEqual(feature.geometry);
    const order=layers.map(l=>l.id);expect(order.indexOf('rockdev-thematic-fill')).toBeGreaterThan(order.indexOf('rockdev-raster-ortofotos'));
    expect(order.indexOf('rockdev-thematic-line')).toBeLessThan(order.indexOf('rockdev-overlay:roads'));
    expect(order.at(-1)).toBe('rockdev-thematic-highlight');
    updateThematicLayers(map as never,[{...feature,outline:[outer.slice(0,2)]}]);
    expect(data!.features[0]!.properties!.separateOutline).toBe(true);
    expect(data!.features[1]!.geometry).toEqual({type:'MultiLineString',coordinates:[outer.slice(0,2)]});
    updateThematicLayers(map as never,[distanceLine]);expect(data!.features[0]!.geometry).toEqual(distanceLine.geometry);
    updateThematicLayers(map as never,[]);expect(data!.features).toEqual([]);expect(layers.map(l=>l.id)).toEqual(order);
  });
  it('gives Google both inner rings and ground ordering without turning area fills into click blockers',()=>{
    const options:Record<string,unknown>[]=[];
    class Polygon{path:unknown;innerPaths:unknown;constructor(value:Record<string,unknown>){
      if(Number(value.zIndex)<0)throw Error('Live Google SDK rejects negative zIndex');options.push(value);}remove(){}}
    const elements=googleThematicFeatures({AltitudeMode:{CLAMP_TO_GROUND:'ground'},Polygon3DElement:Polygon,Polyline3DElement:Polygon} as never,
      [feature,{...feature,key:'preview',highlight:true},{...feature,key:'clipped',outline:[outer.slice(0,2)]}],()=>{});
    expect((elements[0] as unknown as Polygon).innerPaths).toHaveLength(1);
    expect((elements[0] as unknown as Polygon).path).toHaveLength(5);
    googleThematicFeatures({AltitudeMode:{CLAMP_TO_GROUND:'ground'},Polyline3DElement:Polygon} as never,[distanceLine],()=>{});
    expect(options.pop()).toMatchObject({strokeWidth:3,path:[{lng:-9,lat:38},{lng:-8,lat:38},{lng:-8,lat:39}]});
    expect(options).toEqual([expect.objectContaining({zIndex:0,fillColor:'#16a08533',altitudeMode:'ground'}),expect.objectContaining({zIndex:998}),
      expect.objectContaining({strokeWidth:0}),expect.objectContaining({zIndex:0,strokeWidth:1.5,path:[{lng:-9,lat:38},{lng:-8,lat:38}]})]);
  });
  it('retains Google geometry and attaches a new viewport before removing the previous one',()=>{
    const live=new Set<unknown>(),events:string[]=[];let fail=false;
    class Polygon{path:unknown;innerPaths:unknown;constructor(_options:unknown){if(fail)throw Error('fixture failure');}
      remove(){events.push('remove');live.delete(this);}}
    const sdk={AltitudeMode:{CLAMP_TO_GROUND:'ground'},Polygon3DElement:Polygon} as never;
    const host={append:(...items:unknown[])=>{events.push('append');items.forEach(item=>live.add(item));}},scene=new GoogleThematicScene();
    scene.sync(sdk,host,[feature],()=>{});const retained=[...live][0];events.length=0;
    scene.sync(sdk,host,[{...feature}],()=>{});expect([...live]).toEqual([retained]);expect(events).toEqual([]);
    fail=true;expect(()=>scene.sync(sdk,host,[{...feature,key:'next'}],()=>{})).toThrow('fixture failure');
    expect([...live]).toEqual([retained]);fail=false;
    scene.sync(sdk,host,[{...feature,key:'next'}],()=>{});expect(events).toEqual(['append','remove']);
    expect(live.size).toBe(1);expect(live.has(retained)).toBe(false);
    scene.clear();expect(live.size).toBe(0);
  });
  it('keeps Cesium holes, layer opacity and an outline above operational objects for previews',()=>{
    vi.stubGlobal('window',new EventTarget());vi.stubGlobal('document',Object.assign(new EventTarget(),{hidden:false}));
    const viewer={canvas:new EventTarget(),isDestroyed:()=>false,useDefaultRenderLoop:true,
      scene:{postUpdate:new CesiumEvent(),requestRender:vi.fn()},creditDisplay:{addStaticCredit:vi.fn(),removeStaticCredit:vi.fn()},
      dataSources:{add:vi.fn(async()=>{}),remove:vi.fn()},camera:{moveStart:new CesiumEvent(),positionWC:{x:0,y:0,z:1},heading:0,pitch:-1,roll:0}};
    const overlays=new CesiumSceneOverlays(viewer as never,()=>0);
    overlays.sync({hierarchyPlaces:[],thematicFeatures:[distanceLine,feature,{...feature,key:'preview',highlight:true},
      {...feature,key:'clipped',outline:[outer.slice(0,2)]}]} as never,{west:-10,east:-7,south:37,north:40,zoom:10});
    expect(overlays.thematic.entities.getById('thematic:distance-line:0')!.polyline!.positions!.getValue(JulianDate.now())).toHaveLength(3);
    const polygon=overlays.thematic.entities.getById('thematic:area:0')!.polygon!;
    expect(polygon.hierarchy!.getValue(JulianDate.now()).holes).toHaveLength(1);
    expect(polygon.material!.getValue(JulianDate.now()).color).toEqual(Color.fromCssColorString('#16a085').withAlpha(.2));
    expect(polygon.zIndex!.getValue()).toBe(-30);
    expect(overlays.thematic.entities.getById('thematic:preview:0')!.polygon!.zIndex!.getValue()).toBe(998);
    expect(overlays.thematic.entities.getById('thematic:clipped:0:edge:0')).toBeUndefined();
    expect(overlays.thematic.entities.getById('thematic:clipped:outline:0')!.polyline!.positions!.getValue(JulianDate.now())).toHaveLength(2);
    const retained=overlays.thematic.entities.getById('thematic:area:0');
    overlays.sync({hierarchyPlaces:[],thematicFeatures:[{...feature}]} as never,{west:-9.5,east:-7.5,south:37.5,north:39.5,zoom:11});
    expect(overlays.thematic.entities.getById('thematic:area:0')).toBe(retained);
    expect(overlays.thematic.entities.getById('thematic:preview:0')).toBeUndefined();
    expect(overlays.data.entities.getById('thematic:area:0')).toBeUndefined();
    overlays.sync({hierarchyPlaces:[],thematicFeatures:[]} as never,{west:-10,east:-7,south:37,north:40,zoom:10});
    expect(overlays.thematic.entities.getById('thematic:area:0')).toBeUndefined();overlays.destroy();
    expect(viewer.dataSources.remove).toHaveBeenCalledWith(overlays.thematic,true);
  });
  it('picks a Google point at its retained coordinate and uses the source color',()=>{
    class Marker extends EventTarget{children:unknown[]=[];append(value:unknown){this.children.push(value);}remove(){}}
    class Pin{constructor(readonly options:Record<string,unknown>){}}
    const inspect=vi.fn(),point:GeoJSON.Point={type:'Point',coordinates:[-9,38]};
    const [marker]=googleThematicFeatures({AltitudeMode:{CLAMP_TO_GROUND:'ground'},Marker3DInteractiveElement:Marker,PinElement:Pin} as never,
      [{...feature,geometry:point}],inspect);
    marker!.dispatchEvent(new Event('gmp-click'));
    expect(inspect).toHaveBeenCalledWith([-9,38]);
    expect((marker as unknown as Marker).children[0]).toMatchObject({options:{background:'#16a085'}});
  });
});

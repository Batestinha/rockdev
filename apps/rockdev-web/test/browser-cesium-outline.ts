import {ArcType,Cartesian3,Cartographic,Cesium3DTileset,ClassificationType,Color,ColorGeometryInstanceAttribute,CustomDataSource,GeometryInstance,HeadingPitchRange,Matrix4,PolylineColorAppearance,PolylineGeometry,PolylineOutlineMaterialProperty,Primitive,Viewer,ConstantProperty,CallbackProperty} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import {CesiumSceneOverlays} from '../src/cesium-scene-overlays.js';

// Real Cesium on an owned cliff: compares ways of drawing one boundary that crosses it.
const viewer=new Viewer('map',{baseLayer:false,globe:false,geocoder:false,baseLayerPicker:false,animation:false,timeline:false,homeButton:false,
  sceneModePicker:false,navigationHelpButton:false,fullscreenButton:false,infoBox:false,selectionIndicator:false,skyBox:false,skyAtmosphere:false,
  requestRenderMode:true,maximumRenderTimeChange:Infinity,msaaSamples:1,contextOptions:{webgl:{alpha:false,antialias:false}}});
viewer.scene.postProcessStages.fxaa.enabled=true;
const tiles=await Cesium3DTileset.fromUrl('/fixture/tileset.json',{enableCollision:true,skipLevelOfDetail:true,asynchronouslyLoadImagery:true});
viewer.scene.primitives.add(tiles);
const source=new CustomDataSource('outline');await viewer.dataSources.add(source);
const magenta=Color.fromCssColorString('#ff00ff');
const center=Matrix4.getTranslation(tiles.root.transform,new Cartesian3()),c=Cartographic.fromCartesian(center);
const lon=c.longitude*180/Math.PI,lat=c.latitude*180/Math.PI;
// A closed ring: crosses the cliff twice, part on the beach and part on the plateau behind the edge.
const ring:[number,number][]=[[lon-.002,lat-.002],[lon+.002,lat-.002],[lon+.002,lat+.002],[lon-.002,lat+.002],[lon-.002,lat-.002]];
const densified=ring.flatMap(([x,y],i)=>{const n=ring[i+1];if(!n)return [[x,y] as [number,number]];return Array.from({length:40},(_,k)=>[x+(n[0]-x)*k/40,y+(n[1]-y)*k/40] as [number,number]);});
const flat=ring.map(([x,y])=>Cartesian3.fromDegrees(x,y));
let primitive:Primitive|undefined;
const heightAt=(p:[number,number])=>tiles.getHeight(Cartographic.fromDegrees(p[0],p[1]),viewer.scene);
const draped=()=>densified.flatMap(p=>{const h=heightAt(p);return h===undefined?[]:[Cartesian3.fromDegrees(p[0],p[1],h+1)];});
const clear=()=>{source.entities.removeAll();if(primitive){viewer.scene.primitives.remove(primitive);primitive=undefined;}};
const width=5;
const variants:Record<string,()=>void>={
  none(){clear();},
  classified(){clear();source.entities.add({polyline:{positions:flat,width,clampToGround:true,classificationType:ClassificationType.CESIUM_3D_TILE,material:magenta}});},
  entityPlain(){clear();source.entities.add({polyline:{positions:draped(),width,arcType:ArcType.NONE,material:magenta}});},
  entityDepthFail(){clear();source.entities.add({polyline:{positions:draped(),width,arcType:ArcType.NONE,material:magenta,depthFailMaterial:magenta}});},
  entityDepthFailLate(){clear();const e=source.entities.add({polyline:{positions:[],width,arcType:ArcType.NONE,material:magenta,depthFailMaterial:magenta}});
    setTimeout(()=>{e.polyline!.positions=new ConstantProperty(draped());viewer.scene.requestRender();},500);},
  // One requested frame after the positions arrive, and none afterwards (request-render mode as on the live map).
  entityDepthFailLateSingle(){clear();const e=source.entities.add({polyline:{positions:[],width,arcType:ArcType.NONE,material:magenta,depthFailMaterial:magenta}});
    setTimeout(()=>{e.polyline!.positions=new ConstantProperty(draped());viewer.scene.requestRender();},500);},
  entityDynamic(){clear();const p=draped();source.entities.add({polyline:{positions:new CallbackProperty(()=>p,false),width,arcType:ArcType.NONE,material:magenta,depthFailMaterial:magenta}});},
  outlineDepthFail(){clear();const m=new PolylineOutlineMaterialProperty({color:magenta,outlineColor:Color.WHITE,outlineWidth:1});
    source.entities.add({polyline:{positions:draped(),width:width+2,arcType:ArcType.NONE,material:m,depthFailMaterial:m}});},
  translucentDepthFail(){clear();const m=magenta.withAlpha(.3);source.entities.add({polyline:{positions:draped(),width,arcType:ArcType.NONE,material:m,depthFailMaterial:m}});},
  churn(){clear();const pts=draped();const add=()=>{source.entities.suspendEvents();source.entities.removeAll();source.entities.add({polyline:{positions:pts,width,arcType:ArcType.NONE,material:magenta,depthFailMaterial:magenta}});source.entities.resumeEvents();};
    add();const t=setInterval(add,700);setTimeout(()=>clearInterval(t),2200);},
  outlineLate(){clear();const m=new PolylineOutlineMaterialProperty({color:magenta,outlineColor:Color.WHITE,outlineWidth:1});
    const e=source.entities.add({polyline:{positions:[],width:width+2,arcType:ArcType.NONE,material:m,depthFailMaterial:m}});
    setTimeout(()=>{e.polyline!.positions=new ConstantProperty(draped());viewer.scene.requestRender();},500);},
  primitiveNoDepth(){clear();primitive=viewer.scene.primitives.add(new Primitive({geometryInstances:new GeometryInstance({
      geometry:new PolylineGeometry({positions:draped(),width,arcType:ArcType.NONE,vertexFormat:PolylineColorAppearance.VERTEX_FORMAT}),
      attributes:{color:ColorGeometryInstanceAttribute.fromColor(magenta)}}),
    appearance:new PolylineColorAppearance({translucent:false,renderState:{depthTest:{enabled:false},depthMask:false}}),asynchronous:false})) as Primitive;},
};
const overlays=new CesiumSceneOverlays(viewer,point=>tiles.getHeight(point,viewer.scene));
const footprint={type:'Polygon',coordinates:[ring]};
const footprintProps=(faded=false)=>({hierarchyPlaces:[],containerColors:{REGION:'#ff00ff',AREA:'#ff00ff',SECTOR:'#ff00ff'},
  containerFootprints:[{place:{placeId:'S',name:'S',kind:'SECTOR',footprint,lifecycle:'DEVELOPMENT_STARTED'},active:!faded,interactive:false,faded}]}) as never;
const view={west:lon-.1,east:lon+.1,south:lat-.1,north:lat+.1,zoom:16};
let churn:ReturnType<typeof setInterval>|undefined;
Object.assign(variants,{
  // The real overlay code, synced repeatedly as the live map does while data arrives.
  realOverlayChurn(){clear();clearInterval(churn);overlays.sync(footprintProps(),view);churn=setInterval(()=>overlays.sync(footprintProps(),view),300);},
  realOverlayStopped(){clearInterval(churn);overlays.sync(footprintProps(),view);},
  realOverlayRemoved(){clearInterval(churn);overlays.sync({hierarchyPlaces:[],containerFootprints:[]} as never,view);},
});
const settle=(ms=2500)=>new Promise<void>(resolve=>{const until=performance.now()+ms;const tick=()=>{viewer.scene.requestRender();if(performance.now()>until)resolve();else setTimeout(tick,120);};tick();});
viewer.camera.flyToBoundingSphere(tiles.boundingSphere,{duration:0,offset:new HeadingPitchRange(0,-.45,1100)});
const anchorState=()=>{const a=(overlays as any).boundaryAnchors;const list=[...a.anchors.values()] as any[];return {size:list.length,pending:list.filter(x=>x.pending).length,valued:list.filter(x=>x.position.getValue(viewer.clock.currentTime)).length,moving:a.moving,active:a.active,timer:a.timer!==undefined,loop:viewer.useDefaultRenderLoop,hidden:document.hidden,settled:typeof a.onSettled,height:a.getHeight(list[0]?.point)};};
const debug=()=>{const t=viewer.clock.currentTime;console.log('anchors '+JSON.stringify(anchorState()));return overlays.boundaries.entities.values.map(e=>{const p=e.polyline!;const pos=p.positions?.getValue(t) as Cartesian3[]|undefined;
  return {id:e.id,show:e.isShowing,count:pos?.length,height:pos?.[0]?Cartographic.fromCartesian(pos[0]).height:null,width:p.width?.getValue(t),material:p.material?.getType(t),fail:p.depthFailMaterial?.getType(t),clamp:p.clampToGround?.getValue(t),arc:p.arcType?.getValue(t),sources:viewer.dataSources.contains(overlays.boundaries),srcShow:overlays.boundaries.show};});};
Object.assign(window,{outline:{debug,viewer,tiles,variants,settle,heightAt,ring,draped,ready:()=>tiles.tilesLoaded,
  look:(heading:number,pitch:number,range:number)=>{viewer.camera.flyToBoundingSphere(tiles.boundingSphere,{duration:0,offset:new HeadingPitchRange(heading,pitch,range)});viewer.scene.requestRender();},
  sample:()=>{const p=draped();return {points:p.length,of:densified.length};}}});
document.title='ready';

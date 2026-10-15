import {ferrataBrowserProof} from './ferrata-browser-proof.js';
import {Cartesian3,Cartographic,Cesium3DTileset,Viewer} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import {attachCesiumOrbitCollision} from '../src/cesium-orbit-collision.js';
import {attachCesiumTouchInput} from '../src/cesium-touch-input.js';
import {attachCesiumCameraSurface} from '../src/cesium-camera-surface.js';
import {retainCesiumCollisionReads} from '../src/cesium-collision-cache.js';
import {attachCesiumMotionQuality} from '../src/cesium-motion-quality.js';
import {moveSceneCamera,fitSceneCoordinates,viewCamera} from '../src/cesium-map-camera.js';
import {MAP_PLACE_EXPANSION_ZOOMS} from '@topomare/rockdev-contracts';

const viewer=new Viewer('map',{baseLayer:false,globe:false,geocoder:false,baseLayerPicker:false,
  animation:false,timeline:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,
  fullscreenButton:false,infoBox:false,selectionIndicator:false,skyBox:false,skyAtmosphere:false,
  requestRenderMode:true,maximumRenderTimeChange:Infinity,msaaSamples:1,contextOptions:{webgl:{antialias:false}}});
const tiles=await Cesium3DTileset.fromUrl('/fixture/tileset.json',{enableCollision:true});viewer.scene.primitives.add(tiles);
const collision=retainCesiumCollisionReads(tiles,8*1024**2),surface=attachCesiumCameraSurface(viewer,collision.pick);
const legacy=new URLSearchParams(location.search).get('legacy')==='1';
const touch=attachCesiumTouchInput(viewer);
const orbit=legacy?undefined:attachCesiumOrbitCollision(viewer,point=>tiles.getHeight(point,viewer.scene));
const motion=attachCesiumMotionQuality(viewer,tiles,matchMedia('(max-width:800px)').matches);
let recording=false,trustedInputs=0,frames:{time:number;position:number[];pitch:number;heading:number;direction:number[];clearance:number|null}[]=[];
for(const type of ['pointerdown','pointermove','touchstart'])viewer.canvas.addEventListener(type,event=>{if(event.isTrusted)trustedInputs++;});
viewer.scene.postRender.addEventListener(()=>{
  if(!recording)return;
  const camera=viewer.camera,p=camera.positionWC,d=camera.directionWC,height=tiles.getHeight(camera.positionCartographic,viewer.scene);
  frames.push({time:performance.now(),position:[p.x,p.y,p.z],direction:[d.x,d.y,d.z],pitch:camera.pitch,heading:camera.heading,
    clearance:height===undefined?null:camera.positionCartographic.height-height});
  if(frames.length>10000)throw Error('Unbounded camera trace');
});
const reset=()=>{recording=false;frames=[];trustedInputs=0;
  moveSceneCamera(viewer,{center:[-9.15,38.749995],zoom:20.5,bearing:0},-Math.PI/12,100);};
reset();
const snapshot=()=>({legacy,ready:tiles.tilesLoaded,frames,stops:orbit?.stats.collisionStops??0,trustedInputs,
  position:Cartesian3.clone(viewer.camera.positionWC),pitch:viewer.camera.pitch,
  collision:tiles.enableCollision&&viewer.scene.screenSpaceCameraController.enableCollisionDetection,moving:motion.snapshot().moving});
Object.assign(window,{cliffFixture:{viewer,tiles,reset,snapshot,ferrata:()=>ferrataBrowserProof(viewer),start:()=>{frames=[];recording=true;},stop:()=>{recording=false;return snapshot();},
  gestureReset:()=>moveSceneCamera(viewer,{center:[-9.15,38.749995],zoom:18.5,bearing:0},-Math.PI/4,100),
  sky:()=>{reset();viewer.camera.setView({orientation:{heading:0,pitch:-.002,roll:0}});viewer.scene.requestRender();return viewer.camera.pitch;},
  fit:(kind:keyof typeof MAP_PLACE_EXPANSION_ZOOMS)=>{
    recording=false;const maximum=MAP_PLACE_EXPANSION_ZOOMS[kind];
    fitSceneCoordinates(viewer,[[-9.15001,38.75001],[-9.14999,38.75003]],0,maximum);
    return {maximum};
  },camera:()=>viewCamera(viewer,undefined,collision.pick),
  destroy:()=>{orbit?.();touch();surface();motion();collision();viewer.destroy();}}});
document.getElementById('status')!.textContent='Ready';

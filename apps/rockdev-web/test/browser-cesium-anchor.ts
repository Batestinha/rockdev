import {Cartographic,Cesium3DTileset,Viewer} from 'cesium';
import 'cesium/Build/Cesium/Widgets/widgets.css';
import {attachCesiumCameraAnchor} from '../src/cesium-camera-anchor.js';
import {attachCesiumMotionQuality} from '../src/cesium-motion-quality.js';
import {retainCesiumCollisionReads} from '../src/cesium-collision-cache.js';
import {moveSceneCamera} from '../src/cesium-map-camera.js';

// Actual Cesium traversal, WebGL, camera controller and production helpers.
// Both mesh revisions are procedurally owned surfaces served by the runner.
const viewer=new Viewer('map',{baseLayer:false,globe:false,geocoder:false,baseLayerPicker:false,
  animation:false,timeline:false,homeButton:false,sceneModePicker:false,navigationHelpButton:false,
  fullscreenButton:false,infoBox:false,selectionIndicator:false,skyBox:false,skyAtmosphere:false,
  requestRenderMode:true,maximumRenderTimeChange:Infinity,msaaSamples:1,contextOptions:{webgl:{antialias:false}}});
const mobile=matchMedia('(max-width:800px)').matches;
const tiles=await Cesium3DTileset.fromUrl('/fixture/tileset.json',{enableCollision:true,maximumScreenSpaceError:mobile?24:16});
viewer.scene.primitives.add(tiles);
const collision=retainCesiumCollisionReads(tiles,16*1024**2);
const motion=attachCesiumMotionQuality(viewer,tiles,mobile);
let corrections=0,rendered=0,trustedInputs=0,queries=0,measuringRefinement=false,refinementMotionFrames=0;
const anchor=attachCesiumCameraAnchor(viewer,p=>{queries++;return tiles.getHeight(p,viewer.scene);},()=>true,()=>{corrections++;});
const camera={center:[-9.15,38.75] as [number,number],zoom:17,bearing:0};
const recenter=()=>anchor.set(moveSceneCamera(viewer,camera,-Math.PI/4,100));
recenter();
viewer.scene.postRender.addEventListener(()=>{rendered++;});
viewer.scene.postUpdate.addEventListener(()=>{if(measuringRefinement&&motion.snapshot().moving)refinementMotionFrames++;});
viewer.canvas.addEventListener('pointerdown',e=>{if(e.isTrusted)trustedInputs++;});
document.getElementById('refine')!.onclick=()=>{measuringRefinement=true;void fetch('/fixture/refine',{method:'POST'}).then(()=>viewer.scene.requestRender());};
document.getElementById('recenter')!.onclick=recenter;
const snapshot=()=>{const p=viewer.camera.positionWC;return {corrections,queries,rendered,trustedInputs,refinementMotionFrames,
  position:[p.x,p.y,p.z],heading:viewer.camera.heading,pitch:viewer.camera.pitch,
  height:tiles.getHeight(Cartographic.fromDegrees(...camera.center),viewer.scene),scale:viewer.resolutionScale,
  screenError:tiles.maximumScreenSpaceError,motion:motion.snapshot(),tilesLoaded:tiles.tilesLoaded,
  collision:tiles.enableCollision&&viewer.scene.screenSpaceCameraController.enableCollisionDetection};};
Object.assign(window,{anchorFixture:{snapshot,viewer,tiles,destroy:()=>{anchor.destroy();motion();collision();viewer.destroy();}}});
document.getElementById('status')!.textContent='Ready';

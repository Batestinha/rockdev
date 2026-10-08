import {Cartesian2,type Cesium3DTileset,type Viewer} from 'cesium';
import {pickSceneCoordinate} from './cesium-map-camera.js';

/** A usable frame is ready even while higher-detail tiles keep streaming.
 * Metadata completion or a visible overlay alone cannot establish readiness. */
export function attachCesiumReadiness(viewer:Viewer,tileset:Cesium3DTileset,
  active:()=>boolean,onReady:()=>void){
  let visible=false,done=false;
  const removers=[
    viewer.scene.preRender.addEventListener(()=>{visible=false;}),
    tileset.tileVisible.addEventListener(()=>{visible=true;}),
    viewer.scene.postRender.addEventListener(()=>{
      if(done||!visible||!active()||viewer.isDestroyed())return;
      const {clientWidth:width,clientHeight:height}=viewer.canvas;
      if(width<=0||height<=0)return;
      if(![[.5,.5],[.5,.7],[.3,.5],[.7,.5]].some(([x,y])=>
        pickSceneCoordinate(viewer,new Cartesian2(width*x!,height*y!))))return;
      done=true;removers.forEach(remove=>remove());onReady();
    }),
  ];
  return()=>{done=true;removers.forEach(remove=>remove());};
}

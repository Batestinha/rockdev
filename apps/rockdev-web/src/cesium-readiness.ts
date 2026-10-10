import {Cartesian2,type Cesium3DTileset,type Viewer} from 'cesium';
import {pickSceneSurface} from './cesium-map-camera.js';

/** A usable frame is ready even while higher-detail tiles keep streaming.
 * Metadata completion or a visible overlay alone cannot establish readiness. */
export function attachCesiumReadiness(viewer:Viewer,tileset:Cesium3DTileset,
  active:()=>boolean,onReady:(height:number)=>void){
  let visible=false,done=false;
  const removers=[
    viewer.scene.preRender.addEventListener(()=>{visible=false;}),
    tileset.tileVisible.addEventListener(()=>{visible=true;}),
    viewer.scene.postRender.addEventListener(()=>{
      if(done||!visible||!active()||viewer.isDestroyed())return;
      const {clientWidth:width,clientHeight:height}=viewer.canvas;
      if(width<=0||height<=0)return;
      const surface=[[.5,.5],[.5,.7],[.3,.5],[.7,.5]].map(([x,y])=>
        pickSceneSurface(viewer,new Cartesian2(width*x!,height*y!))).find(Boolean);
      if(!surface)return;
      done=true;removers.forEach(remove=>remove());onReady(surface.height);
    }),
  ];
  return()=>{done=true;removers.forEach(remove=>remove());};
}

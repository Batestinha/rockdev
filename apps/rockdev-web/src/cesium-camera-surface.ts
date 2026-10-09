import {Ray,SceneMode,type Cartesian2,type Cartesian3,type Scene,type Viewer} from 'cesium';

type SurfacePick=(ray:Ray,scene:Scene,result?:Cartesian3)=>Cartesian3|undefined;
type DepthScene=Scene&{pickPositionWorldCoordinates:(point:Cartesian2,result?:Cartesian3)=>Cartesian3|undefined};

/** Camera navigation needs the visible photogrammetry surface, not a GPU depth
 * readback that drains the render queue on each new drag. Use Cesium's exact
 * native ray/triangle intersection with the bounded collision-reader cache.
 * Scope this to the synchronous camera-controller update. Editing, selection
 * and other depth consumers keep their original depth-buffer behavior. */
export function attachCesiumCameraSurface(viewer:Viewer,pick:SurfacePick){
  const scene=viewer.scene as DepthScene,controller=scene.screenSpaceCameraController as Scene['screenSpaceCameraController']&{
    update:(...args:unknown[])=>unknown};
  const update=controller.update,depth=scene.pickPositionWorldCoordinates,ray=new Ray();
  let updating=false;const stats={queries:0,hits:0,fallbacks:0};
  if(typeof update!=='function'||typeof depth!=='function')return Object.assign(()=>{},{stats});
  const cameraDepth:DepthScene['pickPositionWorldCoordinates']=function(this:DepthScene,point,result){
    if(updating&&scene.mode===SceneMode.SCENE3D&&scene.verticalExaggeration===1){
      stats.queries++;const cast=viewer.camera.getPickRay(point,ray),hit=cast&&pick(cast,scene,result);
      if(hit&&Number.isFinite(hit.x)&&Number.isFinite(hit.y)&&Number.isFinite(hit.z)){stats.hits++;return hit;}
      stats.fallbacks++;
    }
    return depth.call(this,point,result);
  };
  const cameraUpdate:typeof update=function(this:typeof controller,...args){
    const previous=updating;updating=true;try{return update.apply(this,args);}finally{updating=previous;}
  };
  scene.pickPositionWorldCoordinates=cameraDepth;controller.update=cameraUpdate;
  return Object.assign(()=>{
    if(scene.pickPositionWorldCoordinates===cameraDepth)scene.pickPositionWorldCoordinates=depth;
    if(controller.update===cameraUpdate)controller.update=update;
  },{stats});
}

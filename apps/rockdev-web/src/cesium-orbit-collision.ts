import {Cartesian3,SceneMode,type Cartographic,type Viewer} from 'cesium';

type Input={eventType:number;modifier?:number}|number;
type MovementReader=(type:number,modifier?:number)=>unknown;
type TiltMovement={startPosition:{x:number;y:number};endPosition:{x:number;y:number}};

/** Native Cesium orbiting first rotates, then lifts a colliding camera and
 * rotates its orientation around the old pivot. Beside a cliff this can move
 * tens of metres in one input step. Stop that colliding increment at the last
 * pose instead. Reversing the gesture remains possible; ordinary pan/zoom and
 * stationary terrain refinement retain native collision correction.
 *
 * This small adapter observes pinned Cesium 1.146's synchronous controller
 * update and height read. The normal height is cached at the previous camera
 * position, so orbit checks use the proposed position on the already loaded
 * mesh. These bounded native queries share the collision-reader cache. No
 * provider geometry or heights are persisted. */
export function attachCesiumOrbitCollision(viewer:Viewer,heightAt:(point:Cartographic)=>number|undefined){
  const scene=viewer.scene, camera=viewer.camera;
  const controller=scene.screenSpaceCameraController as typeof scene.screenSpaceCameraController&{
    update:(...args:unknown[])=>unknown;
    _aggregator?:{getMovement:MovementReader;getLastMovement:MovementReader;isButtonDown:(type:number,modifier?:number)=>boolean};
    _lastInertiaTiltMovement?:{inertiaEnabled:boolean};
    _looking?:boolean;
  };
  // Keep the orbit below the horizon. Crossing the up axis can strand the
  // terrain pivot behind the camera, making reverse drags unresponsive.
  const priorLimit=controller.maximumTiltAngle,limit=Math.PI/2-.01;
  controller.maximumTiltAngle=Math.min(priorLimit??limit,limit);
  const stats={collisionStops:0,heightQueries:0};
  const ownHeight=Object.getOwnPropertyDescriptor(scene,'globeHeight');
  let prototype:object|null=scene,height=ownHeight;
  while(!height&&(prototype=Object.getPrototypeOf(prototype)))height=Object.getOwnPropertyDescriptor(prototype,'globeHeight');
  const readHeight=height?.get,aggregator=controller._aggregator,update=controller.update;
  const restoreLimit=()=>{if(controller.maximumTiltAngle===Math.min(priorLimit??limit,limit))controller.maximumTiltAngle=priorLimit;};
  if(!readHeight||!aggregator||typeof update!=='function')return Object.assign(restoreLimit,{stats});
  const movement=aggregator.getMovement,lastMovement=aggregator.getLastMovement;
  const position=new Cartesian3(),direction=new Cartesian3(),up=new Cartesian3(),right=new Cartesian3();
  let updating=false,orbit=false,inertia=false,collided=false;
  const isTilt=(type:number,modifier?:number)=>{
    const events=(Array.isArray(controller.tiltEventTypes)?controller.tiltEventTypes:[controller.tiltEventTypes]) as Input[];
    return events.some(event=>typeof event==='number'?event===type&&modifier===undefined:event?.eventType===type&&event.modifier===modifier);
  };
  const retainTiltDirection=(value:unknown)=>{
    if(!value||typeof value!=='object')return value;
    const combined=value as {angleAndHeight?:TiltMovement},tilt=(combined.angleAndHeight??value) as TiltMovement;
    if(!tilt.startPosition||!tilt.endPosition)return value;
    // When a tilt starts on sky, Cesium changes from orbit to look3D. Those
    // paths interpret vertical dragging in opposite directions. Read the
    // fallback flag lazily: it is chosen inside tilt3D after reading this
    // movement. Keep the orbit direction without changing pinch distance,
    // horizontal rotation, or the separate free-look gesture.
    const adapted={...tilt,get endPosition(){const end=tilt.endPosition;
      return controller._looking?{x:end.x,y:2*tilt.startPosition.y-end.y}:end;}};
    return combined.angleAndHeight?{...combined,angleAndHeight:adapted}:adapted;
  };
  const movementReader=(read:MovementReader,last=false):MovementReader=>function(this:typeof aggregator,type,modifier){
    const result=read.call(this,type,modifier);
    // Other input handlers also inspect their last movement during this same
    // update. They must not clear the fact that a tilt was already handled.
    if(updating&&result&&isTilt(type,modifier)){
      if(last)inertia=true;else orbit=true;
      return retainTiltDirection(result);
    }
    return result;
  };
  const readMovement=movementReader(movement),readLastMovement=movementReader(lastMovement,true);
  const collisionHeight=function(this:typeof scene){
    const value=readHeight.call(this) as number|undefined;
    // Cesium also reads expired inertia without applying it. Do not suppress
    // ordinary stationary refinement just because an old drag is remembered.
    const inertialOrbit=inertia&&controller._lastInertiaTiltMovement?.inertiaEnabled&&
      (!Cartesian3.equalsEpsilon(position,camera.position,0,1e-7)||!Cartesian3.equalsEpsilon(direction,camera.direction,0,1e-9));
    if(updating&&(orbit||inertialOrbit)&&controller.enableInputs&&controller.enableTilt&&controller.enableCollisionDetection&&
      scene.mode===SceneMode.SCENE3D){
      stats.heightQueries++;const current=heightAt(camera.positionCartographic),surface=current!==undefined&&Number.isFinite(current)?current:undefined;
      // A missing hit is not the previous camera position's surface. In
      // particular, a coarser cliff tile can briefly raise globeHeight before
      // the orbit moves outside that tile. Reusing that height here traps the
      // camera below an unrelated surface and rejects every reverse drag.
      // Keep the native no-hit behavior; later loaded geometry is checked by
      // the next update, and non-orbit refinement keeps its normal height.
      if(surface!==undefined&&Number.isFinite(surface)&&camera.positionCartographic.height<surface+controller.minimumZoomDistance-1e-7)collided=true;
      return surface;
    }
    return value;
  };
  const orbitUpdate:typeof update=function(this:typeof controller,...args){
    Cartesian3.clone(camera.position,position);Cartesian3.clone(camera.direction,direction);
    Cartesian3.clone(camera.up,up);Cartesian3.clone(camera.right,right);
    const events=(Array.isArray(controller.tiltEventTypes)?controller.tiltEventTypes:[controller.tiltEventTypes]) as Input[];
    // Render/refinement frames can occur between physical pointer movements.
    // Keep their collision correction inside the same held orbit gesture.
    orbit=events.some(event=>typeof event==='number'?aggregator.isButtonDown(event):event&&aggregator.isButtonDown(event.eventType,event.modifier));
    inertia=false;collided=false;updating=true;
    try{
      const result=update.apply(this,args);
      // A new touch pivot can put the camera above the horizon even when
      // Cesium's pivot-relative maximumTiltAngle was respected. Stop that
      // increment too, so reversing a two-finger tilt cannot flip the view.
      const tiltOutsideView=(orbit||inertia&&controller._lastInertiaTiltMovement?.inertiaEnabled)&&camera.pitch>-.001;
      if(collided||tiltOutsideView){
        Cartesian3.clone(position,camera.position);Cartesian3.clone(direction,camera.direction);
        Cartesian3.clone(up,camera.up);Cartesian3.clone(right,camera.right);
        if(controller._lastInertiaTiltMovement)controller._lastInertiaTiltMovement.inertiaEnabled=false;
        stats.collisionStops++;
      }
      return result;
    }finally{updating=false;}
  };
  Object.defineProperty(scene,'globeHeight',{configurable:true,get:collisionHeight});
  aggregator.getMovement=readMovement;aggregator.getLastMovement=readLastMovement;controller.update=orbitUpdate;
  return Object.assign(()=>{
    restoreLimit();
    if(controller.update===orbitUpdate)controller.update=update;
    if(aggregator.getMovement===readMovement)aggregator.getMovement=movement;
    if(aggregator.getLastMovement===readLastMovement)aggregator.getLastMovement=lastMovement;
    if(Object.getOwnPropertyDescriptor(scene,'globeHeight')?.get===collisionHeight){
      if(ownHeight)Object.defineProperty(scene,'globeHeight',ownHeight);else Reflect.deleteProperty(scene,'globeHeight');
    }
  },{stats});
}

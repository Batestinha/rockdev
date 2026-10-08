import {BillboardVisualizer,LabelVisualizer,type CustomDataSource,type Entity,type JulianDate,type Viewer} from 'cesium';
import {observeCesiumCameraMotion} from './cesium-camera-motion.js';

const propertyNames=new WeakMap<object,string[]>();
function constantGraphics(graphics:object|undefined){
  if(!graphics)return true;
  const prototype=Object.getPrototypeOf(graphics);let keys=propertyNames.get(prototype);
  if(!keys){keys=Object.entries(Object.getOwnPropertyDescriptors(prototype))
    .filter(([key,descriptor])=>descriptor.get&&key!=='definitionChanged').map(([key])=>key);propertyNames.set(prototype,keys);}
  return keys.every(key=>{const property=(graphics as Record<string,{isConstant?:boolean}|undefined>)[key];return !property||property.isConstant===true;});
}
function constantEntity(entity:Entity){
  return !entity.availability&&!entity.parent&&entity.position?.isConstant!==false&&
    constantGraphics(entity.billboard)&&constantGraphics(entity.label);
}

/** Cesium 1.146's native symbol visualizers reassign every property of every
 * entity on every tick, even if constant. During navigation reuse only a
 * successful, unchanged static-symbol update. Native primitive rendering,
 * clustering and all geometry visualizers continue unmodified. */
export function retainStaticCesiumSymbols(viewer:Viewer,source:CustomDataSource){
  type Visualizer={update:(time:JulianDate)=>boolean};
  const visualizers=(source as CustomDataSource&{_visualizers?:Visualizer[]})._visualizers;
  if(!Array.isArray(visualizers))return()=>{};
  let revision=0,moving=false;
  const pending=new Set(source.entities.values),dynamic=new Set<Entity>();
  const changed=source.entities.collectionChanged.addEventListener((_collection,added,removed,modified)=>{
    revision++;for(const entity of removed){pending.delete(entity);dynamic.delete(entity);}
    for(const entity of [...added,...modified])pending.add(entity);
  });
  const removeMotion=observeCesiumCameraMotion(viewer,value=>{moving=value;});
  const staticProperties=()=>{
    // Audit only changed entities, not all 1,800 symbols whenever one terrain
    // anchor refines. Availability/external parents bypass this optimization.
    for(const entity of pending){if(constantEntity(entity))dynamic.delete(entity);else dynamic.add(entity);}
    pending.clear();return dynamic.size===0;
  };
  const restore:(()=>void)[]=[];
  for(const visualizer of visualizers){
    if(!(visualizer instanceof BillboardVisualizer)&&!(visualizer instanceof LabelVisualizer))continue;
    const original=visualizer.update;let appliedRevision=-1,ready=false;
    const update=function(this:Visualizer,time:JulianDate){
      if(moving&&ready&&appliedRevision===revision&&staticProperties())return true;
      const startRevision=revision,result=original.call(this,time);ready=result;appliedRevision=startRevision;
      // Validate changed entities at rest, so a fresh gesture does not incur a
      // complete property audit before it can move the camera.
      if(!moving)staticProperties();return result;
    };
    visualizer.update=update;restore.push(()=>{if(visualizer.update===update)visualizer.update=original;});
  }
  return()=>{changed();removeMotion();restore.forEach(remove=>remove());};
}

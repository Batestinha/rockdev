import {Cartographic,Cartesian3,ConstantPositionProperty,ConstantProperty,Color,CustomDataSource,HeightReference,SceneTransforms,type Viewer} from 'cesium';
import type {MapLocationSource,LocationFix} from './map-location-service.js';
import {locationDotImage,LOCATION_CONE_IMAGE,headingTarget} from './map-location-artwork.js';
export function attachCesiumLocation(viewer:Viewer,source:MapLocationSource,getHeight?:(point:Cartographic)=>number|undefined){
  let surfaceHeight:number|undefined,sampledAt=0;
  const data=new CustomDataSource('My location');let stopped=false,lastFix:LocationFix|undefined,lastHeading:number|undefined,lastStatus:string|undefined;
  const dot=data.entities.add({id:'rockdev-location-dot',show:false,billboard:{image:locationDotImage(false),width:20,height:20,heightReference:HeightReference.CLAMP_TO_GROUND,disableDepthTestDistance:Infinity}});
  const cone=data.entities.add({id:'rockdev-location-cone',show:false,billboard:{image:LOCATION_CONE_IMAGE,width:80,height:80,heightReference:HeightReference.CLAMP_TO_GROUND,disableDepthTestDistance:Infinity}});
  const halo=data.entities.add({id:'rockdev-location-accuracy',show:false,ellipse:{semiMajorAxis:1,semiMinorAxis:1,material:Color.fromCssColorString('#1677ff').withAlpha(.12),heightReference:HeightReference.CLAMP_TO_GROUND,zIndex:1001}});
  void viewer.dataSources.add(data).then(()=>{if(stopped&&!viewer.isDestroyed())viewer.dataSources.remove(data,true);});
  const projectHeading=()=>{
    const snapshot=source.getSnapshot(),fix=snapshot.fix;const visible=!!fix&&snapshot.status==='READY'&&snapshot.heading!==undefined;cone.show=visible;
    if(!visible)return;
    if(getHeight&&(fix!==lastFix||performance.now()-sampledAt>1000)){sampledAt=performance.now();surfaceHeight=getHeight(Cartographic.fromDegrees(...fix.coordinate));}
    if(getHeight&&surfaceHeight===undefined){cone.show=false;return;}
    const a=SceneTransforms.worldToWindowCoordinates(viewer.scene,Cartesian3.fromDegrees(...fix.coordinate,surfaceHeight??0)),b=SceneTransforms.worldToWindowCoordinates(viewer.scene,Cartesian3.fromDegrees(...headingTarget(fix,snapshot.heading!),surfaceHeight??0));
    if(!a||!b){cone.show=false;return;}
    const heading=-Math.atan2(b.x-a.x,a.y-b.y);
    if(lastHeading===undefined||Math.abs(heading-lastHeading)>.001){cone.billboard!.rotation=new ConstantProperty(heading);lastHeading=heading;}
  };
  const update=()=>{
    if(stopped||viewer.isDestroyed())return;const snapshot=source.getSnapshot(),fix=snapshot.fix;
    dot.show=halo.show=!!fix;
    if(fix!==lastFix&&fix){sampledAt=0;lastFix=fix;const p=new ConstantPositionProperty(Cartesian3.fromDegrees(...fix.coordinate));dot.position=cone.position=halo.position=p;
      halo.ellipse!.semiMajorAxis=halo.ellipse!.semiMinorAxis=new ConstantProperty(Math.max(.5,fix.accuracy));}
    if(snapshot.status!==lastStatus){lastStatus=snapshot.status;dot.billboard!.image=new ConstantProperty(locationDotImage(snapshot.status!=='READY'));dot.billboard!.color=new ConstantProperty(Color.WHITE.withAlpha(snapshot.status==='READY'?1:.6));}
    projectHeading();viewer.scene.requestRender();
  };
  const unsubscribe=source.subscribe(update),removeRender=viewer.scene.postRender.addEventListener(projectHeading);update();
  return()=>{stopped=true;unsubscribe();removeRender();if(!viewer.isDestroyed())viewer.dataSources.remove(data,true);};
}

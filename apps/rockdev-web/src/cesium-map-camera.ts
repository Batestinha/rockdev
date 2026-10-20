import {Cartesian2,Cartesian3,Cartographic,Ellipsoid,HeadingPitchRange,IntersectionTests,Matrix4,Math as CMath,Plane,type Viewer,type Ray,type Scene} from 'cesium';
import {DEFAULT_MAP_CAMERA,type MapCamera,type MapViewport} from './map-view-policy.js';
const circumference=40075016.68557849;
// Coarse globe triangles and transient depth passes are not usable ground.
// Keep navigation/editing within the physical above-ground Earth envelope.
function usableHeight(height:number|undefined):height is number{
  return height!==undefined&&Number.isFinite(height)&&height>=-1000&&height<=10000;
}
export function cameraRange(camera:MapCamera,height:number,fov=Math.PI/3){
  return circumference*Math.cos(CMath.toRadians(camera.center[1]))/512/2**camera.zoom*
    Math.max(1,height)/(2*Math.tan(fov/2));
}
/** Only depth-backed scene positions are acceptable for edits. Never silently
 * save ellipsoid intersections where mesh/terrain has not loaded or in sky. */
export function pickSceneSurface(viewer:Viewer,point:Cartesian2):Cartographic|undefined{
  if(!viewer.scene.pickPositionSupported)return;
  const value=viewer.scene.pickPosition(point);if(!value)return;
  const coordinate=Cartographic.fromCartesian(value);
  if(!coordinate||!Number.isFinite(coordinate.longitude)||!Number.isFinite(coordinate.latitude)||Math.abs(coordinate.latitude)>CMath.toRadians(85)||!usableHeight(coordinate.height))return;
  return coordinate;
}
export function pickSceneCoordinate(viewer:Viewer,point:Cartesian2):[number,number]|undefined{
  const coordinate=pickSceneSurface(viewer,point);if(!coordinate)return;
  return [CMath.toDegrees(coordinate.longitude),CMath.toDegrees(coordinate.latitude)];
}
/** drillPick/height sampling use offscreen passes. Read editor coordinates only
 * after a fresh main-view render, never from one of those stale depth buffers. */
export function pickSceneCoordinateAfterRender(viewer:Viewer,point:Cartesian2):Promise<[number,number]|undefined>{
  if(viewer.isDestroyed())return Promise.resolve(undefined);
  return new Promise(resolve=>{
    const timer=setTimeout(()=>{remove();resolve(undefined);},2000);
    const remove=viewer.scene.postRender.addEventListener(()=>{
      remove();clearTimeout(timer);resolve(viewer.isDestroyed()?undefined:pickSceneCoordinate(viewer,point));
    });viewer.scene.requestRender();
  });
}
export type SceneRayPicker=(ray:Ray,scene:Scene)=>Cartesian3|undefined;
/** Direct dolly toward the rendered cursor anchor. Native collision handling
 * remains enabled; no reorientation, easing or asynchronous height query. */
export function zoomSceneCamera(viewer:Viewer,delta:number,previous:MapCamera,pick:SceneRayPicker|undefined,point?:Cartesian2){
  const current=viewCamera(viewer,previous,pick),step=Math.max(0,Math.min(22,current.zoom+delta))-current.zoom;
  if(!step||!pick)return;
  const cursor=point??new Cartesian2(viewer.canvas.clientWidth/2,viewer.canvas.clientHeight/2);
  const ray=viewer.camera.getPickRay(cursor),target=ray?pick(ray,viewer.scene):undefined;
  if(!target&&point)return zoomSceneCamera(viewer,delta,previous,pick);
  if(!target)return;
  const vector=Cartesian3.subtract(target,viewer.camera.positionWC,new Cartesian3()),range=Cartesian3.magnitude(vector);
  if(range<=0)return;
  viewer.camera.move(Cartesian3.normalize(vector,vector),range-Math.max(8,range*2**-step));
  viewer.scene.requestRender();
}
export function viewCamera(viewer:Viewer,previous:MapCamera=DEFAULT_MAP_CAMERA,pick?:SceneRayPicker):MapCamera{
  const canvas=viewer.canvas,point=new Cartesian2(canvas.clientWidth/2,canvas.clientHeight/2);
  // No ground in the centre pixel (sky or unloaded mesh) means retain the last
  // valid anchor. Guessing an ellipsoid hit would shift a renderer handoff.
  // A depth pixel has finite GPU precision (several centimetres even while
  // subpixel). Handoffs use the native rendered-mesh ray intersection, shared
  // with the bounded collision cache, so rounding cannot accumulate.
  const ray=pick?viewer.camera.getPickRay(point):undefined,hit=ray?pick?.(ray,viewer.scene):undefined;
  const candidate=hit?Cartographic.fromCartesian(hit):undefined;
  const surface=pick?(candidate&&usableHeight(candidate.height)?candidate:undefined):pickSceneSurface(viewer,point);
  const target=surface?Cartesian3.fromRadians(surface.longitude,surface.latitude,surface.height):undefined;
  const ground=target;
  if(!ground)return previous;
  const cartographic=Cartographic.fromCartesian(ground),center:[number,number]=[CMath.toDegrees(cartographic.longitude),CMath.toDegrees(cartographic.latitude)];
  const distance=Cartesian3.distance(viewer.camera.positionWC,ground),frustum=viewer.camera.frustum;
  const fov='fovy' in frustum?Number(frustum.fovy):Math.PI/3;
  const zoom=Math.log2(circumference*Math.cos(cartographic.latitude)*Math.max(1,canvas.clientHeight)/(1024*Math.max(1,distance)*Math.tan(fov/2)));
  return {center,zoom:Math.max(0,Math.min(22,zoom)),bearing:CMath.toDegrees(viewer.camera.heading),tilt:90+CMath.toDegrees(viewer.camera.pitch)};
}
export function moveSceneCamera(viewer:Viewer,next:MapCamera,pitch=viewer.camera.pitch,heightHint?:number){
  const frustum=viewer.camera.frustum,fov='fovy' in frustum?Number(frustum.fovy):Math.PI/3;
  const center=Cartesian3.fromDegrees(...next.center);
  // sampleHeight queries only the already rendered scene to place the camera,
  // not to derive or persist terrain measurements.
  const height=heightHint??(viewer.scene.sampleHeightSupported?viewer.scene.sampleHeight(Cartographic.fromDegrees(...next.center)):undefined);
  const target=usableHeight(height)?Cartesian3.fromDegrees(...next.center,height):center;
  const offset=new HeadingPitchRange(CMath.toRadians(next.bearing),
    Math.max(-Math.PI/2,Math.min(-Math.PI/12,pitch)),Math.max(8,cameraRange(next,viewer.canvas.clientHeight,fov)));
  viewer.camera.lookAt(target,offset);
  viewer.camera.lookAtTransform(Matrix4.IDENTITY);viewer.scene.requestRender();
  return {target,offset};
}
export function sceneViewport(viewer:Viewer,camera:MapCamera):MapViewport{
  // computeViewRectangle includes the ellipsoid horizon, not just the local
  // photorealistic view. Query the frustum's tangent-plane footprint instead.
  const {clientWidth:width,clientHeight:height}=viewer.canvas;
  const surface=pickSceneSurface(viewer,new Cartesian2(width/2,height/2));
  const target=Cartesian3.fromDegrees(...camera.center,surface?.height??0);
  const plane=Plane.fromPointNormal(target,Ellipsoid.WGS84.geodeticSurfaceNormal(target));
  const points:[number,number][]=[camera.center];
  for(const x of [0,width])for(const y of [0,height]){
    const ray=viewer.camera.getPickRay(new Cartesian2(x,y));
    const hit=ray?IntersectionTests.rayPlane(ray,plane):undefined;
    if(hit){const c=Cartographic.fromCartesian(hit);points.push([CMath.toDegrees(c.longitude),CMath.toDegrees(c.latitude)]);}
  }
  const span=Math.min(170,360*Math.max(width,height)/(512*2**camera.zoom)*4);
  const pad=Math.max(.001,span/40),xs=points.map(p=>p[0]),ys=points.map(p=>p[1]);
  return {west:Math.max(-180,camera.center[0]-span,Math.min(...xs)-pad),
    east:Math.min(180,camera.center[0]+span,Math.max(...xs)+pad),
    south:Math.max(-85,camera.center[1]-span,Math.min(...ys)-pad),
    north:Math.min(85,camera.center[1]+span,Math.max(...ys)+pad),zoom:camera.zoom};
}
/** rightInset reserves the desktop inspector, as the 2D and Google fits do, and centres the fit in the visible part. */
export function fitSceneCoordinates(viewer:Viewer,coordinates:readonly (readonly number[])[],bottomInset=0,maximumZoom=18,rightInset=0){
  if(!coordinates.length)return;
  const west=Math.min(...coordinates.map(c=>c[0]!)),east=Math.max(...coordinates.map(c=>c[0]!)),
    south=Math.min(...coordinates.map(c=>c[1]!)),north=Math.max(...coordinates.map(c=>c[1]!));
  let center:[number,number]=[(west+east)/2,(south+north)/2];
  const width=viewer.canvas.clientWidth,height=viewer.canvas.clientHeight;
  const usableWidth=Math.max(100,width-96-rightInset),usableHeight=Math.max(100,height-Math.min(bottomInset,height*.45)-112);
  const cosine=Math.max(.2,Math.cos(CMath.toRadians(center[1]))),heading=viewer.camera.heading;
  // Fit in the current orientation, reserving a half-view margin for relief
  // and oblique projection. A geographic rectangle placed on the ellipsoid
  // can put a close camera inside elevated terrain, causing collision handling
  // to push it to maximum zoom. Use the same surface anchor as other moves.
  const dx=Math.max(east-west,1e-5),dy=Math.max(north-south,1e-5)/cosine;
  const x=dx*Math.abs(Math.cos(heading))+dy*Math.abs(Math.sin(heading));
  const y=dy*Math.abs(Math.cos(heading))+dx*Math.abs(Math.sin(heading));
  const zoom=Math.max(0,Math.min(maximumZoom,Math.log2(Math.min(usableWidth*360/(512*x),usableHeight*360/(512*y)))-1));
  // Move the camera half the reserved width towards the panel so the fit sits in the unobstructed area.
  const shift=rightInset/2*360/(512*2**(zoom+1));
  if(shift)center=[center[0]+shift*Math.cos(heading),center[1]-shift*Math.sin(heading)*cosine];
  return moveSceneCamera(viewer,{center,zoom,bearing:CMath.toDegrees(heading)});
}

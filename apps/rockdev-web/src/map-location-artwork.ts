import type {LocationFix,LocationSnapshot} from './map-location-service.js';
import type {MapCamera} from './map-view-policy.js';
const radians=(degrees:number)=>degrees*Math.PI/180;
export const LOCATION_CONE_IMAGE='data:image/svg+xml,'+encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="80" height="80" viewBox="0 0 80 80"><defs><linearGradient id="c" x1="0" y1="1" x2="0" y2="0"><stop stop-color="#1677ff" stop-opacity=".55"/><stop offset="1" stop-color="#1677ff" stop-opacity="0"/></linearGradient></defs><path d="M40 40L17 0H63Z" fill="url(#c)"/></svg>');
export const locationDotImage=(stale:boolean)=>'data:image/svg+xml,'+encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" width="20" height="20"><circle cx="10" cy="10" r="10" fill="white"/><circle cx="10" cy="10" r="7" fill="${stale?'#718399':'#1677ff'}"/></svg>`);
export function locationCircle(fix:LocationFix,segments=64):GeoJSON.Polygon{
  const [lon,lat]=fix.coordinate,latitude=radians(lat),longitude=radians(lon),distance=Math.min(fix.accuracy,20_000_000)/6371008.8;
  const ring:GeoJSON.Position[]=[];
  for(let i=0;i<=segments;i++){
    const bearing=i/segments*Math.PI*2;
    const phi=Math.asin(Math.sin(latitude)*Math.cos(distance)+Math.cos(latitude)*Math.sin(distance)*Math.cos(bearing));
    const lambda=longitude+Math.atan2(Math.sin(bearing)*Math.sin(distance)*Math.cos(latitude),Math.cos(distance)-Math.sin(latitude)*Math.sin(phi));
    ring.push([lambda*180/Math.PI,phi*180/Math.PI]);
  }
  return {type:'Polygon',coordinates:[ring]};
}
export function headingTarget(fix:LocationFix,heading:number):[number,number]{
  const a=radians(heading),lat=fix.coordinate[1];return [fix.coordinate[0]+Math.sin(a)*20/(111320*Math.max(.0001,Math.cos(radians(lat)))),lat+Math.cos(a)*20/111320];
}
export function locationCamera(camera:MapCamera,fix:LocationFix,width:number,height:number,bottomInset=0):MapCamera{
  const pixels=Math.max(48,Math.min(width,Math.max(96,height-bottomInset))*.3),scale=40075016.686/512*Math.cos(radians(Math.min(85,Math.abs(fix.coordinate[1]))));
  const zoom=fix.accuracy>50?Math.max(0,Math.min(16,Math.log2(scale*pixels/fix.accuracy))):Math.max(camera.zoom,16);
  // Centre the fix in the unobscured rectangle above a mobile sheet.
  const inset=Math.max(0,Math.min(height-96,bottomInset)),tilt=radians(camera.tilt??0),bearing=radians(camera.bearing);
  const focal=height/(2*Math.tan(radians(35)/2));
  const metres=inset/2*scale/2**zoom/(Math.max(.09,Math.cos(tilt))+inset/2/focal*Math.sin(tilt));
  const center:[number,number]=[fix.coordinate[0]-Math.sin(bearing)*metres/(111320*Math.max(.0001,Math.cos(radians(fix.coordinate[1])))),
    fix.coordinate[1]-Math.cos(bearing)*metres/111320];
  return {...camera,center,zoom};
}
/** Perspective projection on the local ground plane; unlike simply subtracting
 * bearing, this also respects tilt and a marker away from the camera centre. */
export function googleLocationHeading(fix:LocationFix,heading:number,camera:{center:{lng:number;lat:number};range:number;heading:number;tilt:number}){
  const angle=radians(camera.heading),tilt=radians(camera.tilt),scale=111320*Math.cos(radians(camera.center.lat));
  const project=([lng,lat]:[number,number])=>{
    const east=(lng-camera.center.lng)*scale,north=(lat-camera.center.lat)*111320;
    const right=east*Math.cos(angle)-north*Math.sin(angle),forward=east*Math.sin(angle)+north*Math.cos(angle);
    const depth=Math.max(1,camera.range-forward*Math.sin(tilt));
    return [right/depth,-forward*Math.cos(tilt)/depth] as const;
  };
  const a=project(fix.coordinate),b=project(headingTarget(fix,heading));return Math.atan2(b[0]-a[0],a[1]-b[1])*180/Math.PI;
}
export function locationArtwork(doc:Document){
  const root=doc.createElement('div');root.style.cssText='width:80px;height:80px;position:relative;pointer-events:none;display:none';root.setAttribute('aria-hidden','true');
  root.dataset.rockdevLocation='true';
  const cone=doc.createElement('img');cone.src=LOCATION_CONE_IMAGE;cone.alt='';cone.style.cssText='position:absolute;inset:0;width:80px;height:80px;pointer-events:none;transform-origin:40px 40px';
  const dot=doc.createElement('img');dot.alt='';dot.style.cssText='position:absolute;left:30px;top:30px;width:20px;height:20px;pointer-events:none';root.append(cone,dot);
  return {root,paint:(snapshot:LocationSnapshot,heading?:number)=>{
    root.style.display=snapshot.fix?'block':'none';const stale=snapshot.status!=='READY';
    const image=locationDotImage(stale);if(dot.getAttribute('src')!==image)dot.src=image;
    dot.style.opacity=stale?'.6':'1';cone.style.display=!stale&&heading!==undefined?'block':'none';
    if(heading!==undefined)cone.style.transform=`rotate(${heading}deg)`;
  }};
}

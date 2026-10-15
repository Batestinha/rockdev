export type LocationStatus='IDLE'|'LOADING'|'READY'|'STALE'|'DENIED'|'UNAVAILABLE'|'UNSUPPORTED'|'INSECURE';
export type LocationFix={coordinate:[number,number];accuracy:number;timestamp:number;travelHeading?:number};
export type LocationSnapshot={status:LocationStatus;fix?:LocationFix;heading?:number};
export interface MapLocationSource {getSnapshot:()=>LocationSnapshot;subscribe:(listener:()=>void)=>()=>void}
type Orientation=DeviceOrientationEvent&{webkitCompassHeading?:number;webkitCompassAccuracy?:number};
type PermissionOrientation=typeof DeviceOrientationEvent&{requestPermission?:(absolute?:boolean)=>Promise<string>};
export type LocationEnvironment={geolocation?:Pick<Geolocation,'watchPosition'|'clearWatch'>|undefined;target?:Window|undefined;
  secure:boolean;now:()=>number;screenAngle:()=>number;orientation?:PermissionOrientation|undefined};
export function smoothHeading(previous:number|undefined,next:number,weight=.3){
  if(previous===undefined)return (next%360+360)%360;
  const delta=((next-previous+540)%360)-180;return (previous+delta*weight+360)%360;
}
export function compassHeading(event:Pick<Orientation,'alpha'|'beta'|'gamma'|'absolute'|'webkitCompassHeading'|'webkitCompassAccuracy'>,screenAngle:number):number|undefined{
  if(Number.isFinite(event.webkitCompassHeading)&&(event.webkitCompassAccuracy===undefined||event.webkitCompassAccuracy>=0&&event.webkitCompassAccuracy<=90))
    return ((event.webkitCompassHeading!+screenAngle)%360+360)%360;
  if(!event.absolute||event.alpha===null||event.beta===null||event.gamma===null||![event.alpha,event.beta,event.gamma,screenAngle].every(Number.isFinite))return;
  const [a,b,g,s]=[event.alpha,event.beta,event.gamma,screenAngle].map(v=>v*Math.PI/180),x=Math.sin(s!),y=Math.cos(s!);
  // W3C intrinsic Z-X'-Y'' rotation, projected to east/north. The display's
  // top edge changes with screen orientation, including landscape and upside down.
  const east=(Math.cos(a!)*Math.cos(g!)-Math.sin(a!)*Math.sin(b!)*Math.sin(g!))*x-Math.sin(a!)*Math.cos(b!)*y;
  const north=(Math.sin(a!)*Math.cos(g!)+Math.cos(a!)*Math.sin(b!)*Math.sin(g!))*x+Math.cos(a!)*Math.cos(b!)*y;
  if(Math.hypot(east,north)<.001)return;
  return (Math.atan2(east,north)*180/Math.PI+360)%360;
}
function browserEnvironment():LocationEnvironment{
  return {geolocation:typeof navigator==='undefined'?undefined:navigator.geolocation,target:typeof window==='undefined'?undefined:window,
    secure:typeof isSecureContext!=='undefined'&&isSecureContext,now:Date.now,
    screenAngle:()=>typeof screen==='undefined'?0:screen.orientation?.angle??Number((window as Window&{orientation?:number}).orientation??0),
    orientation:typeof DeviceOrientationEvent==='undefined'?undefined:DeviceOrientationEvent as PermissionOrientation};
}
/** Memory-only, reference-counted ownership of ONE browser GPS watcher. Renderer
 * subscriptions observe it; they never start a sensor or reopen permission UI. */
export class MapLocationService implements MapLocationSource {
  private value:LocationSnapshot={status:'IDLE'};private listeners=new Set<()=>void>();private statusListeners=new Set<()=>void>();
  private consumers=new Map<number,{active:boolean;success?:PositionCallback;error?:PositionErrorCallback|null|undefined}>();private sequence=0;
  private watch:number|undefined;private watchGeneration=0;private timer:ReturnType<typeof setInterval>|undefined;
  private compassEnabled=false;private listening=false;private compass:number|undefined;private compassAt=0;private lastHeadingAt=-Infinity;
  private lastPosition:GeolocationPosition|undefined;private disposed=false;
  private compassRequest:Promise<void>|undefined;
  constructor(private env:LocationEnvironment=browserEnvironment()){}
  getSnapshot=()=>this.value;
  getStatus=()=>this.value.status;
  subscribe=(listener:()=>void)=>{this.listeners.add(listener);return()=>{this.listeners.delete(listener);};};
  subscribeStatus=(listener:()=>void)=>{this.statusListeners.add(listener);return()=>{this.statusListeners.delete(listener);};};
  private publish(value:LocationSnapshot){const old=this.value;this.value=value;
    for(const listener of this.listeners)listener();if(old.status!==value.status)for(const listener of this.statusListeners)listener();
  }
  private emit(){
    const now=this.env.now(),fix=this.value.fix;if(!fix)return;
    const stale=now-fix.timestamp>30_000;
    const heading=stale?undefined:this.compass!==undefined&&now-this.compassAt<=5000?this.compass:fix.travelHeading;
    const status=this.value.status==='READY'||this.value.status==='STALE'?stale?'STALE':'READY':this.value.status;
    if(status!==this.value.status||heading!==this.value.heading)this.publish({status,fix,...(heading!==undefined?{heading}:{})});
  }
  private orientation=(event:Event)=>{
    const now=this.env.now();if(now-this.lastHeadingAt<100)return;
    const heading=compassHeading(event as Orientation,this.env.screenAngle());if(heading===undefined)return;
    this.lastHeadingAt=now;this.compassAt=now;this.compass=smoothHeading(this.compass,heading);this.emit();
  };
  /** Call directly in the tap handler before awaiting GPS or another promise. */
  requestCompassAccess(){
    if(this.compassRequest)return this.compassRequest;
    const orientation=this.env.orientation;
    let result:Promise<string>;
    try{result=orientation?.requestPermission?orientation.requestPermission(true):Promise.resolve(orientation?'granted':'denied');}catch{return this.compassRequest=Promise.resolve();}
    return this.compassRequest=result.then(permission=>{if(this.disposed)return;this.compassEnabled=permission==='granted';this.reconcileCompass();}).catch(()=>{/* GPS remains usable when compass is denied. */});
  }
  private reconcileCompass(){
    const enabled=this.compassEnabled&&this.watch!==undefined&&!!this.env.target;
    if(enabled===this.listening)return;this.listening=enabled;
    for(const name of ['deviceorientationabsolute','deviceorientation']){
      if(enabled)this.env.target!.addEventListener(name,this.orientation);else this.env.target?.removeEventListener(name,this.orientation);
    }
    if(!enabled){this.compass=undefined;this.compassAt=0;this.emit();}
  }
  private start(){
    if(this.watch!==undefined||this.disposed)return;
    if(!this.env.secure||!this.env.geolocation){
      const status=this.env.secure?'UNSUPPORTED':'INSECURE';this.publish({status});
      queueMicrotask(()=>{for(const consumer of this.consumers.values())if(consumer.active)consumer.error?.({code:2,message:status,PERMISSION_DENIED:1,POSITION_UNAVAILABLE:2,TIMEOUT:3});});return;
    }
    this.publish({...this.value,status:'LOADING'});const generation=++this.watchGeneration;
    this.watch=this.env.geolocation.watchPosition(position=>{
      if(this.disposed||generation!==this.watchGeneration)return;
      const c=position.coords,now=this.env.now();
      if(![c.longitude,c.latitude,c.accuracy,position.timestamp].every(Number.isFinite)||Math.abs(c.longitude)>180||Math.abs(c.latitude)>90||c.accuracy<0||c.accuracy>20_000_000||position.timestamp>now+5000)return;
      const travelHeading=c.heading!==null&&Number.isFinite(c.heading)&&c.heading>=0&&c.heading<360?c.heading:undefined;
      const fix:LocationFix={coordinate:[c.longitude,c.latitude],accuracy:c.accuracy,timestamp:position.timestamp,...(travelHeading!==undefined?{travelHeading}:{})};
      this.lastPosition=position;this.publish({status:now-position.timestamp>30_000?'STALE':'READY',fix});this.emit();
      for(const consumer of this.consumers.values())if(consumer.active)consumer.success?.(position);
    },error=>{
      if(this.disposed||generation!==this.watchGeneration)return;
      this.publish({status:error.code===1?'DENIED':'UNAVAILABLE'});
      for(const consumer of this.consumers.values())if(consumer.active)consumer.error?.(error);
    },{enableHighAccuracy:true,maximumAge:0,timeout:20_000});
    this.timer=setInterval(()=>this.emit(),1000);this.reconcileCompass();
  }
  private reconcile(){
    if([...this.consumers.values()].some(c=>c.active)){this.start();return;}
    ++this.watchGeneration;if(this.watch!==undefined)this.env.geolocation?.clearWatch(this.watch);this.watch=undefined;
    clearInterval(this.timer);this.timer=undefined;this.reconcileCompass();
    if(!this.consumers.size){this.lastPosition=undefined;this.publish({status:'IDLE'});}
  }
  retry(){
    if(['DENIED','UNAVAILABLE','UNSUPPORTED','INSECURE','STALE'].includes(this.value.status)){
      ++this.watchGeneration;if(this.watch!==undefined)this.env.geolocation?.clearWatch(this.watch);this.watch=undefined;
      clearInterval(this.timer);this.timer=undefined;this.reconcileCompass();this.reconcile();
    }
  }
  acquire(active=true){
    const id=++this.sequence;this.consumers.set(id,{active});this.reconcile();
    return {setActive:(value:boolean)=>{const c=this.consumers.get(id);if(c){c.active=value;this.reconcile();}},
      release:()=>{this.consumers.delete(id);this.reconcile();}};
  }
  /** Compatibility adapter feeds raw GPS fixes to navigation, never compass
   * bearings as travel course. Navigation remains an independent sensor owner. */
  geolocation:Geolocation={
    watchPosition:(success,error)=>{
      const id=++this.sequence;this.consumers.set(id,{active:true,success,error});this.reconcile();
      const current=this.lastPosition;if(current&&this.env.now()-current.timestamp<=30_000)queueMicrotask(()=>{if(this.consumers.has(id))success(current);});
      return id;
    },
    clearWatch:id=>{this.consumers.delete(id);this.reconcile();},
    getCurrentPosition:(success,error)=>{let id:number|undefined;id=this.geolocation.watchPosition(position=>{if(id!==undefined)this.geolocation.clearWatch(id);success(position);},failure=>{if(id!==undefined)this.geolocation.clearWatch(id);error?.(failure);});},
  };
  dispose(){this.disposed=true;this.consumers.clear();this.reconcile();this.listeners.clear();this.statusListeners.clear();}
}

import type {NavigationRequest} from '@topomare/rockdev-contracts';
import type {Route,NavigationSession,SerializableNavState,SerializableNavigationControllerConfig,UserLocation} from '@stadiamaps/ferrostar';
import {loadFerrostar} from './ferrostar-loader.js';
const maneuverOf=(step:Route['steps'][number]|undefined)=>{const content=step?.visualInstructions[0]?.primaryContent;
  return content?{type:content.maneuverType,modifier:content.maneuverModifier,text:content.text}:undefined;};

export interface NavigationState {
  phase:'IDLE'|'PREVIEW'|'NAVIGATING'|'ARRIVED';pending:boolean;follow:boolean;
  route?:Route|undefined;position?:[number,number]|undefined;progress?:{distanceToNextManeuver:number;distanceRemaining:number;durationRemaining:number}|undefined;
  horizontalAccuracy?:number|undefined;locationStatus?:'WAITING'|'APPROXIMATE'|'TRACKING'|undefined;
  instruction?:string|undefined;error?:string|undefined;
  /** The upcoming maneuver, for a turn arrow beside the instruction. */
  // A step's visual instruction describes the maneuver that ends it; its text matches the arrow.
  maneuver?:{type?:string|undefined;modifier?:string|undefined;text?:string|undefined}|undefined;
  voiceAvailable?:boolean|undefined;
}
export interface NavigationProvider {route(request:NavigationRequest,signal:AbortSignal):Promise<Uint8Array>;stop():void}
export const NAVIGATION_CONFIG:SerializableNavigationControllerConfig={
  waypointAdvance:{WaypointWithinRange:30},
  stepAdvanceCondition:{OrAdvanceConditions:{conditions:[
    {DistanceEntryExit:{distanceToEndOfStep:25,distanceAfterEndStep:10,minimumHorizontalAccuracy:25,hasReachedEndOfCurrentStep:false}},
    // Recover after missing a short step or rejoining farther along the route.
    // WhileOnRoute prevents a real detour from silently skipping instructions.
    {DistanceFromStep:{distance:50,minimumHorizontalAccuracy:25,calculationPolicy:'WhileOnRoute'}},
  ]}},
  arrivalStepAdvanceCondition:{DistanceToEndOfStep:{distance:25,minimumHorizontalAccuracy:25}},
  routeDeviationTracking:{StaticThreshold:{minimumHorizontalAccuracy:25,maxAcceptableDeviation:35}},snappedLocationCourseFiltering:'Raw',
};
export class RockdevNavigationController {
  state:NavigationState={phase:'IDLE',pending:false,follow:false};
  private session:NavigationSession|undefined;private navState:SerializableNavState|undefined;
  private request:NavigationRequest|undefined;private abort:AbortController|undefined;private generation=0;
  private watch:number|undefined;private watchGeneration=0;private location:UserLocation|undefined;private deviationFixes=0;private retries=0;private lastReroute=0;
  private spoken=new Set<string>();private voice=false;
  private wake:WakeLockSentinel|undefined;
  private visibility=()=>{
    if(this.state.phase!=='NAVIGATING')return;
    if(document.visibilityState==='hidden'){
      this.location=undefined;
      if(typeof speechSynthesis!=='undefined')speechSynthesis.cancel();
      this.update({locationStatus:'WAITING',error:'Guidance is paused while Rockdev is in the background'});
    }else {this.update({locationStatus:'WAITING',error:'Waiting for a fresh location'});void this.keepAwake();}
  };
  constructor(private readonly provider:NavigationProvider,private readonly publish:(state:NavigationState)=>void,
    private readonly geolocation:Geolocation=navigator.geolocation,private readonly core=loadFerrostar){}
  private update(change:Partial<NavigationState>){this.state={...this.state,...change};this.publish(this.state);}
  private async keepAwake(){
    if(this.wake&&!this.wake.released||typeof navigator==='undefined'||!navigator.wakeLock)return;
    try{const wake=await navigator.wakeLock.request('screen');
      if(this.state.phase==='NAVIGATING')this.wake=wake;else await wake.release();
    }catch{/* Availability depends on browser, visibility and battery state. */}
  }
  async preview(request:NavigationRequest){this.stop();this.request=request;await this.calculate(request,false);}
  private async calculate(request:NavigationRequest,guiding:boolean){
    this.abort?.abort();const abort=new AbortController(),generation=++this.generation;this.abort=abort;this.update({pending:true,error:undefined});
    try{
      const [response,core]=await Promise.all([this.provider.route(request,abort.signal),this.core()]);
      if(abort.signal.aborted||generation!==this.generation)return;
      const adapter=new core.RouteAdapter({Valhalla:{endpointUrl:'https://rockdev.invalid/route',profile:request.mode==='walking'?'pedestrian':request.mode==='cycling'?'bicycle':'auto'}});
      let route:Route;try{route=(adapter.parseResponse(response) as Route[])[0]!;}finally{adapter.free();}
      if(!route||route.geometry.length<2)throw Error('No route is available for these points');
      this.session?.free();this.session=new core.NavigationSession(route,NAVIGATION_CONFIG);this.navState=undefined;this.deviationFixes=0;
      const hidden=guiding&&document.visibilityState==='hidden';
      const location=this.location;
      const fresh=location&&Date.now()-location.timestamp.secs_since_epoch*1000-location.timestamp.nanos_since_epoch/1_000_000<=30_000;
      this.update({route,phase:guiding?'NAVIGATING':'PREVIEW',pending:false,instruction:route.steps[0]?.instruction,maneuver:maneuverOf(route.steps[0]),
        locationStatus:guiding?'WAITING':undefined,
        error:hidden?'Guidance is paused while Rockdev is in the background':guiding&&!fresh?'Waiting for a fresh location':undefined});
      if(guiding&&!hidden&&fresh)this.fix(location);
    }catch(error){if(!abort.signal.aborted&&generation===this.generation)this.update({pending:false,error:error instanceof Error?error.message:'Route calculation failed'});}
  }
  start(voice=false){
    if(!this.session||!this.request||this.state.pending||this.watch!==undefined)return;
    if(!this.geolocation){this.update({error:'This browser does not provide location access'});return;}
    this.voice=voice;this.spoken.clear();this.update({phase:'NAVIGATING',follow:true,locationStatus:'WAITING',error:undefined});
    document.addEventListener?.('visibilitychange',this.visibility);void this.keepAwake();
    const generation=++this.watchGeneration;
    const current=()=>generation===this.watchGeneration&&this.state.phase==='NAVIGATING';
    this.watch=this.geolocation.watchPosition(position=>{
      if(!current()||document.visibilityState==='hidden')return;
      if(Date.now()-position.timestamp>30_000){this.update({locationStatus:'WAITING',error:'Waiting for a fresh location'});return;}
      const c=position.coords;
      try{this.fix({coordinates:{lng:c.longitude,lat:c.latitude},horizontalAccuracy:c.accuracy,courseOverGround:undefined,speed:undefined,
        timestamp:{secs_since_epoch:Math.floor(position.timestamp/1000),nanos_since_epoch:Math.floor(position.timestamp%1000)*1_000_000}});}
      catch{this.update({locationStatus:'WAITING',error:'Guidance could not process this location. Stop and calculate a new route.'});}
    },error=>{if(current()&&document.visibilityState!=='hidden')this.update({locationStatus:'WAITING',error:error.code===1?'Location permission is required for navigation':'Location is unavailable; guidance will resume with a fresh fix'});},
    {enableHighAccuracy:true,maximumAge:0,timeout:20_000});
  }
  private fix(location:UserLocation){
    if(!this.session||this.state.phase!=='NAVIGATING')return;
    const {lng,lat}=location.coordinates,accuracy=location.horizontalAccuracy;
    if(!Number.isFinite(lng)||!Number.isFinite(lat)||Math.abs(lng)>180||Math.abs(lat)>90||!Number.isFinite(accuracy)||accuracy<0)
      throw Error('Invalid location');
    this.location=location;
    // Approximate fixes can locate the user without advancing turns or arrival.
    // Publish them before the accuracy gate so follow/recenter remain useful.
    const position:[number,number]=[lng,lat];
    if(accuracy>50){
      this.deviationFixes=0;
      this.update({position,horizontalAccuracy:accuracy,locationStatus:'APPROXIMATE',error:'Location accuracy is low; waiting before advancing guidance'});return;
    }
    const state=(this.navState?this.session.updateUserLocation(location,this.navState):this.session.getInitialState(location)) as SerializableNavState;
    this.navState=state;const trip=state.tripState;
    this.update({position,horizontalAccuracy:accuracy,locationStatus:'TRACKING',error:undefined});
    if('Complete' in trip){this.finish();return;}
    if(!('Navigating' in trip))return;
    const n=trip.Navigating;
    this.update({progress:n.progress,instruction:n.remainingSteps[0]?.instruction,maneuver:maneuverOf(n.remainingSteps[0]),error:undefined});
    if(this.voice&&n.spokenInstruction&&!this.spoken.has(n.spokenInstruction.utteranceId)&&typeof speechSynthesis!=='undefined'){
      const voices=speechSynthesis.getVoices().filter(voice=>navigator.onLine||voice.localService);
      const voice=voices.find(voice=>voice.lang===this.request?.language)??voices.find(voice=>voice.lang.startsWith(this.request!.language.slice(0,2)));
      this.update({voiceAvailable:Boolean(voice)});
      if(voice){const utterance=new SpeechSynthesisUtterance(n.spokenInstruction.text);utterance.voice=voice;utterance.lang=this.request!.language;
        speechSynthesis.cancel();speechSynthesis.speak(utterance);this.spoken.add(n.spokenInstruction.utteranceId);}
    }
    const off=n.deviation!=='NoDeviation'&&'CompletelyOffRoute' in n.deviation.Deviation.kind;
    this.deviationFixes=off&&location.horizontalAccuracy<=25?this.deviationFixes+1:0;
    if(!off)this.retries=0;
    if(this.deviationFixes>=3&&!this.state.pending&&this.retries<3&&Date.now()-this.lastReroute>30_000){
      this.lastReroute=Date.now();this.retries++;void this.calculate({...this.request!,origin:[location.coordinates.lng,location.coordinates.lat]},true);
    }
  }
  follow(value:boolean){this.update({follow:value});}
  private release(){
    this.watchGeneration++;
    this.generation++;this.abort?.abort();this.abort=undefined;
    if(this.watch!==undefined)this.geolocation.clearWatch(this.watch);this.watch=undefined;
    if(typeof document!=='undefined')document.removeEventListener?.('visibilitychange',this.visibility);
    if(this.wake){void this.wake.release().catch(()=>undefined);this.wake=undefined;}
    this.session?.free();this.session=undefined;this.navState=undefined;this.location=undefined;
    if(typeof speechSynthesis!=='undefined')speechSynthesis.cancel();this.provider.stop();
  }
  private finish(){this.release();this.update({phase:'ARRIVED',pending:false,follow:false,instruction:'You have arrived'});}
  stop(){this.release();this.request=undefined;this.retries=0;this.lastReroute=0;this.deviationFixes=0;
    this.state={phase:'IDLE',pending:false,follow:false};this.publish(this.state);}
}

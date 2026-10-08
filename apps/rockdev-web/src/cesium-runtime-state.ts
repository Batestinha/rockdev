import {MapResourceError,safeMapError,type MapFailureKind} from './map-resource-error.js';
export type CesiumLoadPhase='admission'|'engine'|'root'|'surface'|'frame'|'ready'|'degraded'|'failed';
type Diagnostic={phase:CesiumLoadPhase;atMs:number;failure?:MapFailureKind;status?:number};

/** Small, in-memory, allowlisted report; never accepts provider strings. */
export class CesiumRuntimeState {
  phase:CesiumLoadPhase='admission';
  readonly abort=new AbortController();
  private readonly started=performance.now();
  private readonly events:Diagnostic[]=[];
  private stopDeadline:(()=>void)|undefined;
  inspect:(()=>Record<string,unknown>)|undefined;
  enter(phase:CesiumLoadPhase){this.phase=phase;this.push({phase,atMs:performance.now()-this.started});}
  fault(error:unknown){const safe=safeMapError(error);this.push({phase:this.phase,atMs:performance.now()-this.started,
    failure:safe.kind,...(safe.status===undefined?{}:{status:safe.status})});return safe;}
  private push(event:Diagnostic){this.events.push(event);if(this.events.length>128)this.events.shift();}
  snapshot(){return {phase:this.phase,events:this.events.map(event=>({...event})),scene:this.inspect?.()};}
  watch(active:()=>boolean,expired:()=>void){
    this.stopDeadline?.();
    this.stopDeadline=watchVisibleDeadline(active,()=>{this.fault(new MapResourceError('TIMEOUT'));this.enter('failed');
      this.abort.abort();expired();});
  }
  finish(){this.stopDeadline?.();this.stopDeadline=undefined;}
  dispose(){this.finish();this.abort.abort();this.inspect=undefined;}
}

/** Counts actual elapsed visible time, including long main-thread stalls. */
export function watchVisibleDeadline(active:()=>boolean,expired:()=>void,budget=45000){
  let remaining=budget,last=performance.now(),wasActive=active(),done=false;
  const tick=()=>{
    if(done)return;
    const now=performance.now();if(wasActive)remaining-=now-last;last=now;wasActive=active();
    if(remaining<=0){stop();expired();}
  };
  const timer=setInterval(tick,100);
  const doc=globalThis.document;
  const stop=()=>{done=true;clearInterval(timer);doc?.removeEventListener('visibilitychange',tick);};
  doc?.addEventListener('visibilitychange',tick);return stop;
}
export function publishCesiumDiagnostics(state:CesiumRuntimeState){
  // Keep only this redacted snapshot reader after teardown so failed startup is
  // diagnosable even when the user returns to 2D. A new attempt replaces it.
  Object.defineProperty(window,'__rockdevCesiumDiagnostics',{configurable:true,value:()=>state.snapshot()});
}

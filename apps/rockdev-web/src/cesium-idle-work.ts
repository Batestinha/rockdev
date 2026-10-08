import type {Viewer} from 'cesium';
import {observeCesiumCameraMotion} from './cesium-camera-motion.js';
import {mapRetryDelay} from './map-resource-error.js';

/** Optional overlay work yields to real camera motion and pointer gestures.
 * Waiting jobs own their abort signal; no polling continues while suspended. */
export class CesiumIdleWork {
  private moving=false;
  private pressed=false;
  private active=true;
  private readonly waiting=new Set<()=>void>();
  private readonly lifetime=new AbortController();
  private readonly removeMotion:()=>void;
  constructor(private readonly viewer:Viewer){
    this.removeMotion=observeCesiumCameraMotion(viewer,moving=>{this.moving=moving;this.wake();});
    viewer.canvas.addEventListener('pointerdown',this.down);window.addEventListener('pointerup',this.up);
    window.addEventListener('pointercancel',this.up);window.addEventListener('blur',this.up);
    document.addEventListener('visibilitychange',this.wake);
  }
  private down=()=>{this.pressed=true;};
  private up=()=>{this.pressed=false;this.wake();};
  private ready=()=>this.active&&!this.moving&&!this.pressed&&!document.hidden&&this.viewer.useDefaultRenderLoop;
  private wake=()=>{if(this.ready())for(const next of [...this.waiting])next();};
  setActive(active:boolean){this.active=active;this.wake();}
  async yield(signal:AbortSignal){
    signal=AbortSignal.any([signal,this.lifetime.signal]);
    // Give input and native visualizers a frame even when the camera is idle.
    await mapRetryDelay(16,signal);
    if(this.ready())return;
    await new Promise<void>((resolve,reject)=>{
      const remove=()=>{this.waiting.delete(next);signal.removeEventListener('abort',abort);};
      const next=()=>{remove();resolve();};
      const abort=()=>{remove();reject(signal.reason??new DOMException('Aborted','AbortError'));};
      this.waiting.add(next);signal.addEventListener('abort',abort,{once:true});
      if(signal.aborted)abort();else this.wake();
    });
    signal.throwIfAborted();
  }
  destroy(){
    this.lifetime.abort();this.removeMotion();this.viewer.canvas.removeEventListener('pointerdown',this.down);
    window.removeEventListener('pointerup',this.up);window.removeEventListener('pointercancel',this.up);
    window.removeEventListener('blur',this.up);document.removeEventListener('visibilitychange',this.wake);
  }
}

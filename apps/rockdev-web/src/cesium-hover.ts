import {Cartesian2,type Viewer} from 'cesium';
import {observeCesiumCameraMotion} from './cesium-camera-motion.js';

/** Picking is a synchronous offscreen GPU render. Never put it in the camera
 * drag path; resolve the cursor only after the pointer and camera settle. */
export function attachCesiumHover(viewer:Viewer,enabled:()=>boolean,toolCursor:()=>string,hit:(point:Cartesian2)=>boolean){
  const canvas=viewer.canvas;
  let timer:ReturnType<typeof setTimeout>|undefined,point:Cartesian2|undefined,moving=false,pressed=false;
  const cancel=()=>{clearTimeout(timer);timer=undefined;};
  const schedule=()=>{
    cancel();canvas.style.cursor=toolCursor()||(pressed?'grabbing':'');
    if(!point||pressed||moving||!enabled()||toolCursor())return;
    timer=setTimeout(()=>{
      timer=undefined;
      if(point&&!pressed&&!moving&&enabled()&&!toolCursor())canvas.style.cursor=hit(point)?'pointer':'';
    },120);
  };
  const move=(event:PointerEvent)=>{
    const rect=canvas.getBoundingClientRect();point=new Cartesian2(event.clientX-rect.left,event.clientY-rect.top);
    pressed=event.buttons!==0;schedule();
  };
  const down=()=>{pressed=true;cancel();canvas.style.cursor=toolCursor()||'grabbing';};
  const up=()=>{pressed=false;schedule();};
  const leave=()=>{point=undefined;cancel();canvas.style.cursor='';};
  const blur=()=>{pressed=false;leave();};
  canvas.addEventListener('pointermove',move);canvas.addEventListener('pointerdown',down);
  canvas.addEventListener('pointerleave',leave);canvas.addEventListener('wheel',leave,{passive:true});
  window.addEventListener('pointerup',up);window.addEventListener('pointercancel',blur);window.addEventListener('blur',blur);
  const removeMotion=observeCesiumCameraMotion(viewer,value=>{moving=value;
    if(moving){cancel();canvas.style.cursor=toolCursor()||(pressed?'grabbing':'');}else schedule();});
  return()=>{cancel();removeMotion();canvas.style.cursor='';
    canvas.removeEventListener('pointermove',move);canvas.removeEventListener('pointerdown',down);
    canvas.removeEventListener('pointerleave',leave);canvas.removeEventListener('wheel',leave);
    window.removeEventListener('pointerup',up);window.removeEventListener('pointercancel',blur);window.removeEventListener('blur',blur);
  };
}

import {Cartesian2,Cartesian3,Cartographic,SceneTransforms,type Viewer} from 'cesium';
import type {WorkspaceMapProps} from './workspace-map-types.js';
import {pickSceneCoordinate} from './cesium-map-camera.js';

/** Only editor handles use DOM, retaining keyboard and touch accessibility.
 * All ordinary place/candidate markers remain GPU billboards. */
export function attachCesiumEditHandles(viewer:Viewer,host:HTMLElement,props:WorkspaceMapProps,onUnavailable:()=>void){
  const vertices=(props.approachDraft?.vertices??[]).map(v=>({...v,move:v.drag?
    (coordinate:[number,number])=>props.approachDraft?.onDrag(v.drag!.section,v.drag!.vertex,coordinate):undefined}));
  if(props.draftMarker&&props.onDraftMarkerChange)vertices.push({id:'draft-position',coordinate:props.draftMarker,
    label:'Draft position: drag or use arrow keys',move:props.onDraftMarkerChange});
  const cleanup:(()=>void)[]=[],controls=viewer.scene.screenSpaceCameraController;
  for(const vertex of vertices){
    const button=document.createElement('button');button.type='button';button.className='cesium-edit-handle';
    button.setAttribute('aria-label',vertex.label);button.title=vertex.label;button.textContent='•';host.append(button);
    let coordinate=vertex.coordinate,dragging=false,pointerId:number|undefined,inputs=true;
    // sampleHeight performs an offscreen depth pass. Never run it from
    // postRender: that would invalidate the main-view depth buffer just before
    // the next click. Resample only when the handle's coordinate changes.
    const surfaceHeight=()=>viewer.scene.sampleHeightSupported?viewer.scene.sampleHeight(Cartographic.fromDegrees(...coordinate)):undefined;
    let height=surfaceHeight();
    const refresh=()=>{
      const projected=SceneTransforms.worldToWindowCoordinates(viewer.scene,Cartesian3.fromDegrees(...coordinate,height??0));
      button.hidden=!projected||projected.x<0||projected.y<0||projected.x>viewer.canvas.clientWidth||projected.y>viewer.canvas.clientHeight;
      if(projected){button.style.left=projected.x+'px';button.style.top=projected.y+'px';}
    };
    const finish=()=>{if(pointerId!==undefined&&button.hasPointerCapture(pointerId))button.releasePointerCapture(pointerId);
      pointerId=undefined;if(dragging)controls.enableInputs=inputs;dragging=false;};
    button.onpointerdown=event=>{event.stopPropagation();if(!vertex.move||event.button!==0)return;
      event.preventDefault();button.focus({preventScroll:true});inputs=controls.enableInputs;controls.enableInputs=false;
      dragging=true;pointerId=event.pointerId;button.setPointerCapture(event.pointerId);};
    button.onpointermove=event=>{event.stopPropagation();if(!dragging)return;
      const rect=viewer.canvas.getBoundingClientRect(),next=pickSceneCoordinate(viewer,new Cartesian2(event.clientX-rect.left,event.clientY-rect.top));
      if(next){coordinate=next;refresh();}viewer.scene.requestRender();};
    button.onpointerup=event=>{event.stopPropagation();if(dragging){
      const rect=viewer.canvas.getBoundingClientRect(),next=pickSceneCoordinate(viewer,new Cartesian2(event.clientX-rect.left,event.clientY-rect.top));
      finish();if(next)vertex.move?.(next);else onUnavailable();
    }};
    button.onpointercancel=finish;button.onclick=event=>{event.stopPropagation();if('drag' in vertex&&vertex.drag)props.approachDraft?.onSelectVertex?.(vertex.drag.vertex);};
    button.onkeydown=event=>{
      if(event.key==='Escape'){finish();event.stopPropagation();return;}
      if(!vertex.move||!['ArrowLeft','ArrowRight','ArrowUp','ArrowDown'].includes(event.key))return;
      event.preventDefault();event.stopPropagation();
      const step=(event.shiftKey?10:1)/111320,dx=event.key==='ArrowLeft'?-1:event.key==='ArrowRight'?1:0,dy=event.key==='ArrowUp'?1:event.key==='ArrowDown'?-1:0;
      vertex.move([coordinate[0]+dx*step/Math.max(.1,Math.cos(coordinate[1]*Math.PI/180)),coordinate[1]+dy*step]);
    };
    const remove=viewer.scene.postRender.addEventListener(refresh);refresh();viewer.scene.requestRender();
    if(host.dataset.focusedHandle===vertex.id){button.focus({preventScroll:true});delete host.dataset.focusedHandle;}
    cleanup.push(()=>{if(document.activeElement===button)host.dataset.focusedHandle=vertex.id;finish();remove();button.remove();});
  }
  return ()=>cleanup.forEach(remove=>remove());
}

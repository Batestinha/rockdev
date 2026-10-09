import type {GoogleMaps3DLibrary} from './google-maps-loader.js';
import type {WorkspaceAccessOverlay} from './workspace-approach-map.js';

export function createGoogleAccessLine(sdk:GoogleMaps3DLibrary,line:WorkspaceAccessOverlay['lines'][number],
  onPaths:WorkspaceAccessOverlay['onPaths']|undefined,onHit?:((event:Event)=>void)):HTMLElement|undefined{
  // Only the interactive class emits gmp-click. Plain lines leave drawing
  // gestures to the map while an approach draft is active.
  const Constructor=onPaths?sdk.Polyline3DInteractiveElement:sdk.Polyline3DElement;
  if(!Constructor)return undefined;
  const element=new Constructor({path:line.coordinates.map(([lng,lat])=>({lng,lat})),
    altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,
    strokeColor:line.preferred?'#f59e0b':'#2f855a',strokeWidth:line.preferred?7:4,zIndex:line.preferred?320:300});
  element.setAttribute('aria-label',line.choices.map(choice=>choice.name).join(', '));
  if(onPaths)element.addEventListener('gmp-click',event=>{event.stopPropagation();if(onHit)onHit(event);else onPaths(line.choices);});
  return element;
}

import {APPROACH_COLOR,PREFERRED_APPROACH_COLOR} from '@topomare/rockexplorer/map/access-presentation';
import type {GoogleMaps3DLibrary} from './google-maps-loader.js';
import type {WorkspaceAccessOverlay} from './workspace-approach-map.js';
import {googleAccessLinePieces} from './access-line-pieces.js';

export function createGoogleAccessLines(sdk:GoogleMaps3DLibrary,line:WorkspaceAccessOverlay['lines'][number],
  onPaths:WorkspaceAccessOverlay['onPaths']|undefined,onHit?:((event:Event)=>void)):HTMLElement[]{
  // Only the interactive class emits gmp-click. Plain lines leave drawing
  // gestures to the map while an approach draft is active.
  const Constructor=onPaths?sdk.Polyline3DInteractiveElement:sdk.Polyline3DElement;
  if(!Constructor)return [];
  return googleAccessLinePieces(line).flatMap(piece=>{
  const element=new Constructor({path:piece.coordinates.map(([lng,lat])=>({lng,lat})),
    altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,drawsOccludedSegments:true,
    strokeColor:line.preferred?PREFERRED_APPROACH_COLOR:APPROACH_COLOR,strokeWidth:line.preferred?5:4,outerColor:'#fffdf7',outerWidth:.4,zIndex:line.preferred?320:300});
  element.setAttribute('aria-label',line.choices.map(choice=>choice.name).join(', '));
  if(onPaths)element.addEventListener('gmp-click',event=>{event.stopPropagation();if(onHit)onHit(event);else onPaths(line.choices);});
  if(!line.preferred)return [element];
  const centre=new Constructor({path:piece.coordinates.map(([lng,lat])=>({lng,lat})),altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,
    drawsOccludedSegments:true,strokeColor:'#fffdf7',strokeWidth:1.2,zIndex:321});
  centre.setAttribute('aria-label',line.choices.map(choice=>choice.name).join(', '));
  if(onPaths)centre.addEventListener('gmp-click',event=>{event.stopPropagation();if(onHit)onHit(event);else onPaths(line.choices);});
  return [element,centre];
  });
}

export function createGoogleAccessLabel(sdk:GoogleMaps3DLibrary,line:WorkspaceAccessOverlay['lines'][number],
  onPaths:WorkspaceAccessOverlay['onPaths']|undefined,onHit?:((event:Event)=>void)){
  const coordinate=line.coordinates[Math.floor(line.coordinates.length/2)]!,label=[...new Set(line.choices.map(choice=>choice.name))].join(' / ');
  const marker=new sdk.Marker3DInteractiveElement({altitudeMode:sdk.AltitudeMode.CLAMP_TO_GROUND,label,
    collisionBehavior:'REQUIRED',sizePreserved:true,drawsWhenOccluded:true});
  marker.position={lng:coordinate[0],lat:coordinate[1]};marker.title=label;marker.zIndex=330;
  marker.setAttribute('aria-label',label);
  marker.append(new sdk.PinElement({background:line.preferred?PREFERRED_APPROACH_COLOR:APPROACH_COLOR,borderColor:'#ffffff',glyphText:'·',scale:.5}));
  if(onPaths)marker.addEventListener('gmp-click',event=>{event.stopPropagation();if(onHit)onHit(event);else onPaths(line.choices);});
  return marker;
}

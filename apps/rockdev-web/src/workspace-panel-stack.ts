import {importPanelKey,type ImportsLocation} from './imports-location.js';
import {pushPanelSnapshot} from '@topomare/rockexplorer';
import type {MapHit,MapHitCollection} from './map-hits.js';

/** Everything that decides what the side panel shows. Opening a surface pushes the previous snapshot;
 * Back restores it; Close clears the stack. Data (drafts, queries, filters) stays in ordinary state. */
export interface PanelSnapshot {
  workspace:'places'|'discovery'|'administration';
  imports?:ImportsLocation|undefined;
  taskPanel?:'imports'|'offline'|'work'|'osm'|'preferences'|undefined;
  discoveryView?:string|undefined;
  adminSections?:readonly string[]|undefined;
  coordinate?:readonly [number,number]|undefined;
  placeId?:string|undefined;placeName?:string|undefined;detailsOpen:boolean;placeTab?:string|undefined;
  candidateId?:string|undefined;candidate?:unknown;detectorDetailsOpen:boolean;
  mapHits?:MapHitCollection|undefined;mapHitDetail?:MapHit|undefined;
  scanDetailsOpen:boolean;scanArea?:unknown;
  trailsOpen:boolean;pathView?:string|undefined;
  createOpen:boolean;geometryOpen:boolean;positionOpen:boolean;
  queueOpen:boolean;
  geographic?:{name:string}|undefined;
  searching:boolean;
  detent?:string|undefined;
}
export type PanelSurface='coordinate'|'create'|'geometry'|'position'|'queue'|'hits'|'feature'|'scan'|'place'|'candidate'|'geographic'
  |'paths'|'task'|'discovery'|'administration'|'search';
export {PANEL_STACK_LIMIT} from '@topomare/rockexplorer';

export const HOME_PANEL:PanelSnapshot={workspace:'places',detailsOpen:false,detectorDetailsOpen:false,scanDetailsOpen:false,trailsOpen:false,
  createOpen:false,geometryOpen:false,positionOpen:false,queueOpen:false,searching:false};

/** The one surface a snapshot shows. Opening clears the others, so only a mode can sit beneath it. */
export function panelSurface(s:PanelSnapshot):PanelSurface|undefined{
  if(s.coordinate)return 'coordinate';
  if(s.createOpen)return 'create';
  if(s.geometryOpen)return 'geometry';
  if(s.positionOpen)return 'position';
  if(s.queueOpen)return 'queue';
  if(s.mapHits)return 'hits';
  if(s.mapHitDetail)return 'feature';
  if(s.scanDetailsOpen)return 'scan';
  if(s.detailsOpen&&s.placeId)return 'place';
  if(s.detectorDetailsOpen&&s.candidateId)return 'candidate';
  if(s.geographic)return 'geographic';
  if(s.trailsOpen)return 'paths';
  if(s.taskPanel)return 'task';
  if(s.workspace!=='places')return s.workspace;
  if(s.searching)return 'search';
  return undefined;
}
/** Identity used to collapse repeated opens of the same thing into one Back step. */
export function panelKey(s:PanelSnapshot):string|undefined{
  const surface=panelSurface(s);
  switch(surface){
    case undefined:return undefined;
    case 'coordinate':return 'coordinate:'+s.coordinate!.join(',');
    case 'hits':return 'hits:'+s.mapHits!.hits.map(hit=>hit.key).join(',');
    case 'feature':return 'feature:'+s.mapHitDetail!.key;
    case 'scan':return 'scan:'+String((s.scanArea as {id?:unknown}|undefined)?.id??'');
    case 'place':return 'place:'+s.placeId;
    case 'candidate':return 'candidate:'+s.candidateId;
    case 'geographic':return 'geographic:'+s.geographic!.name;
    case 'task':return s.taskPanel==='imports'?importPanelKey(s.imports):'task:'+s.taskPanel;
    default:return surface;
  }
}
/** Push the snapshot being covered. Nothing is pushed for an empty panel or when reopening the same surface. */
export function pushPanel(stack:readonly PanelSnapshot[],current:PanelSnapshot,nextKey?:string):PanelSnapshot[]{
  return pushPanelSnapshot(stack,current,panelKey(current),nextKey);
}
/** Back label for returning to a snapshot: selections keep the established "Previous object". */
export function panelBackLabel(s:PanelSnapshot):{key:string;name?:string}{
  switch(panelSurface(s)){
    case 'place':return s.placeName?{key:'Back to {name}',name:s.placeName}:{key:'Previous object'};
    case 'hits':case 'feature':case 'candidate':case 'scan':return {key:'Previous object'};
    case 'coordinate':return {key:'Back to coordinate details'};
    case 'create':case 'geometry':case 'position':return {key:'Back to draft'};
    case 'queue':return {key:'Back to queue'};
    case 'geographic':return {key:'Back to map place'};
    case 'paths':return {key:'Back to Paths'};
    case 'task':return {key:s.taskPanel==='imports'?(s.imports?.source?'Back to source':'Back to sources'):s.taskPanel==='work'?'Back to My work':s.taskPanel==='osm'?'Back to OpenStreetMap':s.taskPanel==='preferences'?'Back to Preferences':'Back to Offline'};
    case 'discovery':return {key:'Back to Discovery'};
    case 'administration':return {key:'Back to Administration'};
    case 'search':return {key:'Back to results'};
    default:return {key:'Back'};
  }
}
/** A deep link to a selection inside a mode or task keeps that mode or task one Back step below. */
export function panelStackFromLocation(location:{panel:string|null;imports?:ImportsLocation|undefined;place?:string|undefined;candidate?:string|undefined;pathView?:string|undefined}):PanelSnapshot[]{
  if(location.panel==='imports'&&location.imports?.source){
    const {source,version,sector,proposal,tab,page,...list}=location.imports;
    const root:PanelSnapshot={...HOME_PANEL,taskPanel:'imports',imports:list};
    return proposal?[root,{...root,imports:{...list,source,version,sector,tab,page}}]:[root];
  }
  if(!location.place&&!location.candidate)return [];
  switch(location.panel){
    case 'discovery':case 'administration':return [{...HOME_PANEL,workspace:location.panel}];
    case 'imports':case 'offline':case 'work':case 'osm':case 'preferences':return [{...HOME_PANEL,taskPanel:location.panel}];
    default:return [];
  }
}

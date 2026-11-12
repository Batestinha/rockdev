import type {DraftResume} from './workspace-draft-registry.js';

/** A destination requested from outside the workspace body (Activity, My work, resume links). */
export interface WorkspaceOpenRequest extends DraftResume {candidate?:string|null|undefined;discoveryView?:'overview'|'candidates'|'sources'|'scans'|'activity';
  /** Start an OpenStreetMap point for this RockDev place or parking. */
  osmPoint?:{coordinate?:[number,number];preset:import('@topomare/rockdev-contracts').OsmPreset;subject?:import('@topomare/rockdev-contracts').OsmSubject;name?:string}}
const EVENT='rockdev:open-workspace';

export function requestWorkspaceOpen(request:WorkspaceOpenRequest):void{
  window.dispatchEvent(new CustomEvent<WorkspaceOpenRequest>(EVENT,{detail:request}));
}
export function subscribeWorkspaceOpen(listener:(request:WorkspaceOpenRequest)=>void):()=>void{
  const handle=(event:Event)=>{if(event instanceof CustomEvent&&event.detail&&typeof event.detail==='object')listener(event.detail as WorkspaceOpenRequest);};
  window.addEventListener(EVENT,handle);return()=>window.removeEventListener(EVENT,handle);
}
/** Normalizes server work-item resume targets (nullable fields) into a workspace request. */
export function workItemOpenRequest(resume:{panel:'paths'|'discovery'|'offline'|'work'|'osm'|null;place:string|null;tab:DraftResume['tab']|null;
  pathView:DraftResume['pathView']|null;photo:string|null;problem:string|null;candidate:string|null;trail?:string|null|undefined}):WorkspaceOpenRequest{
  return {panel:resume.panel,...(resume.place?{place:resume.place}:{}),...(resume.tab?{tab:resume.tab}:{}),...(resume.pathView?{pathView:resume.pathView}:{}),
    ...(resume.photo?{photo:resume.photo}:{}),...(resume.problem?{problem:resume.problem}:{}),...(resume.candidate?{candidate:resume.candidate}:{}),...(resume.trail?{trail:resume.trail}:{})};
}

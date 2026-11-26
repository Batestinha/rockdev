import {normalizePlaceSection,type PlaceSection} from '@topomare/rockexplorer';
import {currentDevelopmentStage} from '@topomare/rockexplorer/climbing/retired-stage';
import {CharacteristicFilterQueryParameterV2Schema,type CharacteristicFilterQueryV2} from '@topomare/rockdev-contracts';

import {readImportsLocation,writeImportsLocation,type ImportsLocation} from './imports-location.js';
export type MainView='map'|'browse';
export type WorkspacePanelSection='paths'|'discovery'|'offline'|'work'|'osm'|'preferences'|'administration'|'imports'|null;
export type PathWorkspaceView='trails'|'approaches';
export type AdministrationView='imports'|'providers'|'appearance'|'grouping'|'datasets'|'discovery';
export type BrowseMode='flat'|'tree';
export type BrowseSort='path'|'last-edit'|'grade';
export type BrowseArchive='ACTIVE'|'ARCHIVED'|'ALL';
const recordKinds=['REGION','AREA','SECTOR','BOULDER','SEARCH_AREA','CLIFF_TO_APRON','PHOTO','PROBLEM','CLIMBING_FACILITY','CLIFF','ROUTE','PITCH','CANDIDATE'] as const;
const recordStages=['BUSTED','DEVELOPMENT_STARTED','DEVELOPMENT_ADVANCED','UNREVIEWED','ARCHIVED'] as const;
export type BrowseKind=typeof recordKinds[number];
export type BrowseStage=typeof recordStages[number];
export interface WorkspaceLocation {imports?:ImportsLocation|undefined;view:MainView;panel:WorkspacePanelSection;place:string|undefined;candidate:string|undefined;/** undefined: the record's own first section (Rockexplorer 2.7.0). */
  tab:PlaceSection|'sync'|'rockdb'|undefined;
  browseMode?:BrowseMode;browseSort?:BrowseSort;browseArchive?:BrowseArchive;boulder?:string;photo?:string;problem?:string;
  query?:string;kind?:BrowseKind|undefined;stage?:BrowseStage|undefined;characteristics?:CharacteristicFilterQueryV2;
  pathView?:PathWorkspaceView;adminView?:AdministrationView}
const panels=['paths','discovery','offline','work','osm','preferences','administration','imports'] as const;
const pathViews=['trails','approaches'] as const;
const adminViews=['imports','providers','appearance','grouping','datasets','discovery'] as const;
/** Retired administration sections keep working as links to their new homes. */
const legacyAdminViews:Record<string,AdministrationView>={acquisition:'datasets','map-behavior':'appearance'};

const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
export function readWorkspaceLocation(url:URL):WorkspaceLocation {
  const q=url.searchParams,legacy=q.get('workspace');
  const requestedView=q.get('view');
  const view:MainView=requestedView==='browse'||requestedView==='map'?requestedView:legacy==='places'?'browse':'map';
  const requestedPanel=q.get('panel');
  const discoveryLink=['overview','candidates','sources','scans','activity'].includes(q.get('discoveryView')??'')
    ||uuid.test(q.get('scanRequest')??'');
  // OpenStreetMap moved from a Paths tab to its own destination; old links keep working.
  const panel=requestedPanel==='paths'&&q.get('pathView')==='osm'?'osm':panels.find(value=>value===requestedPanel)??panels.find(value=>value===legacy)
    ??(!q.has('place')&&!q.has('candidate')&&discoveryLink?'discovery':null);
  const requestedTab=q.get('tab');
  const pathView=pathViews.find(value=>value===q.get('pathView')),adminView=adminViews.find(value=>value===q.get('adminView'))??legacyAdminViews[q.get('adminView')??''];
  const base:WorkspaceLocation={view,panel,...(panel==='imports'?{imports:readImportsLocation(url)}:{}),place:q.get('place')??undefined,candidate:q.get('candidate')??undefined,
    ...(pathView?{pathView}:{}),...(adminView?{adminView}:{}),
    tab:requestedTab==='catalog'||requestedTab==='rockdb'?'rockdb':requestedTab==='sync'?'sync':normalizePlaceSection(requestedTab)};
  const query=q.get('q')?.slice(0,240),kind=recordKinds.find(value=>value===q.get('kind')),stage=recordStages.find(value=>value===currentDevelopmentStage(q.get('stage')));
  const raw=q.get('characteristics');
  const filters=CharacteristicFilterQueryParameterV2Schema.safeParse(raw&&raw.length<=8192?raw:undefined);
  const search={...(query?{query}:{}),...(kind?{kind}:{}),...(stage?{stage}:{}),
    ...(filters.success&&filters.data.length?{characteristics:filters.data}:{})};
  if(view!=='browse'&&!['mode','sort','archive','boulder','photo','problem'].some(key=>q.has(key)))return {...base,...search};
  const mode=q.get('mode'),sort=q.get('sort'),archive=q.get('archive');
  const ids=(['boulder','photo','problem'] as const).map(key=>[key,q.get(key)] as const)
    .filter((entry):entry is readonly [typeof entry[0],string]=>entry[1]!==null&&uuid.test(entry[1]));
  return {...base,...search,browseMode:mode==='flat'?'flat':'tree',browseSort:sort==='last-edit'||sort==='grade'?sort:'path',
    browseArchive:archive==='ARCHIVED'||archive==='ALL'?archive:'ACTIVE',...Object.fromEntries(ids)};
}
export function writeWorkspaceLocation(url:URL,location:WorkspaceLocation):URL {
  const next=new URL(url);
  writeImportsLocation(next,location.panel==='imports'?location.imports:undefined);
  next.searchParams.delete('workspace');
  next.searchParams.set('view',location.view);
  if(location.panel)next.searchParams.set('panel',location.panel);else next.searchParams.delete('panel');
  if(location.pathView&&location.pathView!=='trails')next.searchParams.set('pathView',location.pathView);else next.searchParams.delete('pathView');
  if(location.adminView&&location.adminView!=='providers')next.searchParams.set('adminView',location.adminView);else next.searchParams.delete('adminView');
  if(location.tab)next.searchParams.set('tab',location.tab);else next.searchParams.delete('tab');
  for(const key of ['place','candidate'] as const){
    const value=location[key];if(value)next.searchParams.set(key,value);else next.searchParams.delete(key);
  }
  for(const [key,value] of [['q',location.query?.slice(0,240)],['kind',location.kind],['stage',location.stage]] as const){
    if(value)next.searchParams.set(key,value);else next.searchParams.delete(key);
  }
  const filters=CharacteristicFilterQueryParameterV2Schema.safeParse(location.characteristics);
  if(filters.success&&filters.data.length)next.searchParams.set('characteristics',JSON.stringify(filters.data));
  else next.searchParams.delete('characteristics');
  {
    const mode=location.browseMode??'tree',sort=location.browseSort??'path',archive=location.browseArchive??'ACTIVE';
    if(mode==='tree')next.searchParams.delete('mode');else next.searchParams.set('mode',mode);
    if(sort==='path')next.searchParams.delete('sort');else next.searchParams.set('sort',sort);
    if(archive==='ACTIVE')next.searchParams.delete('archive');else next.searchParams.set('archive',archive);
    for(const key of ['boulder','photo','problem'] as const){const value=location[key];
      if(value&&uuid.test(value))next.searchParams.set(key,value);else if(location.view==='browse')next.searchParams.delete(key);}
  }
  return next;
}

/** Typing refines the current exploration entry; navigation creates a Back step. */
export function workspaceNavigationChanged(previous:URL,next:URL):boolean{
  const normalize=(url:URL)=>{const location=readWorkspaceLocation(url);return {...location,browseMode:location.browseMode??'tree',browseSort:location.browseSort??'path',browseArchive:location.browseArchive??'ACTIVE'};};
  const before=normalize(previous),after=normalize(next);
  if(before.imports?.source!==after.imports?.source||before.imports?.proposal!==after.imports?.proposal)return true;
  return (['view','panel','place','candidate','tab','browseMode','browseSort','browseArchive','boulder','photo','problem','pathView','adminView'] as const)
    .some(key=>before[key]!==after[key]);
}

export function workspaceReturnView(state:unknown,fallback:MainView):MainView{
  if(!state||typeof state!=='object'||!('rockdevExploration' in state))return fallback;
  const value=state.rockdevExploration;
  if(!value||typeof value!=='object'||!('version' in value)||value.version!==1||!('returnView' in value))return fallback;
  return value.returnView==='browse'||value.returnView==='map'?value.returnView:fallback;
}

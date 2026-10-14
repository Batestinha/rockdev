export type MainView='map'|'browse';
export type WorkspacePanelSection='discovery'|'offline'|'administration'|null;
export type BrowseMode='flat'|'tree';
export type BrowseSort='path'|'last-edit'|'grade';
export type BrowseArchive='ACTIVE'|'ARCHIVED'|'ALL';
export interface WorkspaceLocation {view:MainView;panel:WorkspacePanelSection;place:string|undefined;candidate:string|undefined;tab:'overview'|'access'|'media'|'sync'|'rockdb';
  browseMode?:BrowseMode;browseSort?:BrowseSort;browseArchive?:BrowseArchive;boulder?:string;photo?:string;problem?:string}
const panels=['discovery','offline','administration'] as const;
const tabs=['overview','access','media','sync','rockdb'] as const;
const uuid=/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/iu;
export function readWorkspaceLocation(url:URL):WorkspaceLocation {
  const q=url.searchParams,legacy=q.get('workspace');
  const requestedView=q.get('view');
  const view:MainView=requestedView==='browse'||requestedView==='map'?requestedView:legacy==='places'?'browse':'map';
  const requestedPanel=q.get('panel');
  const discoveryLink=['overview','candidates','scans','activity'].includes(q.get('discoveryView')??'')
    ||uuid.test(q.get('scanRequest')??'');
  const panel=panels.find(value=>value===requestedPanel)??panels.find(value=>value===legacy)
    ??(!q.has('place')&&!q.has('candidate')&&discoveryLink?'discovery':null);
  const requestedTab=q.get('tab');
  const base:WorkspaceLocation={view,panel,place:q.get('place')??undefined,candidate:q.get('candidate')??undefined,
    tab:requestedTab==='catalog'?'rockdb':tabs.find(value=>value===requestedTab)??'overview'};
  if(view!=='browse')return base;
  const mode=q.get('mode'),sort=q.get('sort'),archive=q.get('archive');
  const ids=(['boulder','photo','problem'] as const).map(key=>[key,q.get(key)] as const)
    .filter((entry):entry is readonly [typeof entry[0],string]=>entry[1]!==null&&uuid.test(entry[1]));
  return {...base,browseMode:mode==='flat'?'flat':'tree',browseSort:sort==='last-edit'||sort==='grade'?sort:'path',
    browseArchive:archive==='ARCHIVED'||archive==='ALL'?archive:'ACTIVE',...Object.fromEntries(ids)};
}
export function writeWorkspaceLocation(url:URL,location:WorkspaceLocation):URL {
  const next=new URL(url);
  next.searchParams.delete('workspace');
  next.searchParams.set('view',location.view);
  if(location.panel)next.searchParams.set('panel',location.panel);else next.searchParams.delete('panel');
  next.searchParams.set('tab',location.tab);
  for(const key of ['place','candidate'] as const){
    const value=location[key];if(value)next.searchParams.set(key,value);else next.searchParams.delete(key);
  }
  if(location.view==='browse'){
    const mode=location.browseMode??'tree',sort=location.browseSort??'path',archive=location.browseArchive??'ACTIVE';
    if(mode==='tree')next.searchParams.delete('mode');else next.searchParams.set('mode',mode);
    if(sort==='path')next.searchParams.delete('sort');else next.searchParams.set('sort',sort);
    if(archive==='ACTIVE')next.searchParams.delete('archive');else next.searchParams.set('archive',archive);
    for(const key of ['boulder','photo','problem'] as const){const value=location[key];
      if(value&&uuid.test(value))next.searchParams.set(key,value);else next.searchParams.delete(key);}
  }
  return next;
}

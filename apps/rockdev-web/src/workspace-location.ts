export type MainView='map'|'browse';
export type WorkspacePanelSection='discovery'|'offline'|'administration'|null;
export interface WorkspaceLocation {view:MainView;panel:WorkspacePanelSection;place:string|undefined;candidate:string|undefined;tab:'overview'|'access'|'media'|'sync'|'catalog'}
const panels=['discovery','offline','administration'] as const;
const tabs=['overview','access','media','sync','catalog'] as const;
export function readWorkspaceLocation(url:URL):WorkspaceLocation {
  const q=url.searchParams,legacy=q.get('workspace');
  const requestedView=q.get('view');
  const view:MainView=requestedView==='browse'||requestedView==='map'?requestedView:legacy==='places'?'browse':'map';
  const requestedPanel=q.get('panel');
  const panel=panels.find(value=>value===requestedPanel)??panels.find(value=>value===legacy)??null;
  const requestedTab=q.get('tab');
  return {view,panel,place:q.get('place')??undefined,candidate:q.get('candidate')??undefined,
    tab:tabs.find(value=>value===requestedTab)??'overview'};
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
  return next;
}

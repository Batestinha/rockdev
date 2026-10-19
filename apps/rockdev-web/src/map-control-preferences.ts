// Expansion is tab-session UI state, not a persistent map/layer preference.
// Do not migrate the old localStorage value: a fresh session uses the defaults.
export const MAP_CONTROL_PREFERENCES_KEY='rockdev-map-controls-session-v2';
export type MapControlSection='objects'|'stages'|'characteristics'|'rasters'|'datasets'|'osm'|'rockdev'|'paths'|'environment'|'analysis';
export type MapControlPreferences={open:boolean;sections:Record<MapControlSection,boolean>};
const sections={objects:true,stages:true,characteristics:false,rasters:false,datasets:false,osm:false,rockdev:false,paths:true,environment:false,analysis:false};
export function mapControlSessionStorage():Storage|undefined {
  try{return typeof window==='undefined'?undefined:window.sessionStorage;}catch{return undefined;}
}
export function readMapControlPreferences(storage:Pick<Storage,'getItem'>|undefined,mobile=false):MapControlPreferences {
  try{const saved:unknown=JSON.parse(storage?.getItem(MAP_CONTROL_PREFERENCES_KEY)??'null');
    if(saved&&typeof saved==='object'){
      const record=saved as Record<string,unknown>,overrides={...record.sections as Record<string,unknown>|undefined};
      for(const [key,legacy] of [['rasters','underlays'],['osm','overlays'],['rockdev','overlays']] as const)
        if(typeof overrides[key]==='undefined'&&typeof overrides[legacy]==='boolean')overrides[key]=overrides[legacy];
      return {open:typeof record.open==='boolean'?record.open:false,sections:Object.fromEntries(Object.entries(sections)
        .map(([key,value])=>[key,typeof overrides?.[key]==='boolean'?overrides[key]:value])) as typeof sections};
    }
  }catch{/* Browsing still works when saved preferences are invalid or disabled. */}
  return {open:false,sections:{...sections}};
}
export function writeMapControlPreferences(storage:Pick<Storage,'getItem'|'setItem'>|undefined,patch:Partial<MapControlPreferences>):void {
  try{const next={...readMapControlPreferences(storage),...patch};
    storage?.setItem(MAP_CONTROL_PREFERENCES_KEY,JSON.stringify(next));}catch{/* Optional storage. */}
}

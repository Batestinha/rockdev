export const MAP_CONTROL_PREFERENCES_KEY='rockdev-map-controls-v1';
export type MapControlSection='objects'|'stages'|'characteristics'|'underlays'|'overlays'|'tools';
export type MapControlPreferences={open:boolean;sections:Record<MapControlSection,boolean>};
const sections={objects:true,stages:true,characteristics:true,underlays:false,overlays:false,tools:false};
export function readMapControlPreferences(storage:Pick<Storage,'getItem'>|undefined,mobile=false):MapControlPreferences {
  try{const saved:unknown=JSON.parse(storage?.getItem(MAP_CONTROL_PREFERENCES_KEY)??'null');
    if(saved&&typeof saved==='object'){
      const record=saved as Record<string,unknown>,overrides=record.sections as Record<string,unknown>|undefined;
      return {open:typeof record.open==='boolean'?record.open:!mobile,sections:Object.fromEntries(Object.entries(sections)
        .map(([key,value])=>[key,typeof overrides?.[key]==='boolean'?overrides[key]:value])) as typeof sections};
    }
  }catch{/* Browsing still works when saved preferences are invalid or disabled. */}
  return {open:!mobile,sections:{...sections}};
}
export function writeMapControlPreferences(storage:Pick<Storage,'getItem'|'setItem'>,patch:Partial<MapControlPreferences>):void {
  try{storage.setItem(MAP_CONTROL_PREFERENCES_KEY,JSON.stringify({...readMapControlPreferences(storage),...patch}));}catch{/* Optional storage. */}
}

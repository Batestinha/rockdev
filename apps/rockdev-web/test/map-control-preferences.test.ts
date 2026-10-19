import {describe,expect,it} from 'vitest';
import {MAP_CONTROL_PREFERENCES_KEY,readMapControlPreferences,writeMapControlPreferences} from '../src/map-control-preferences.js';
describe('map control preferences',()=>{
  it('keeps map controls on demand on desktop and phone while preserving their section defaults',()=>{
    expect(readMapControlPreferences(undefined)).toEqual({open:false,sections:{objects:true,stages:true,characteristics:false,rasters:false,datasets:false,osm:false,rockdev:false,paths:true,environment:false,analysis:false}});
    expect(readMapControlPreferences(undefined,true).open).toBe(false);
  });
  it('preserves user choices while merging a change and rejects invalid stored values',()=>{
    let value=JSON.stringify({open:false,sections:{objects:false,underlays:true,stages:'bad'}});
    const storage={getItem:()=>value,setItem:(_key:string,next:string)=>{value=next;}};
    writeMapControlPreferences(storage,{open:true});
    expect(readMapControlPreferences(storage)).toMatchObject({open:true,sections:{objects:false,rasters:true,stages:true}});
    value='{broken';expect(readMapControlPreferences(storage).open).toBe(false);
  });
  it.each([false,true])('remembers all sections across close/reopen and remount in the same session (mobile=%s)',mobile=>{
    const values=new Map<string,string>(),storage={getItem:(key:string)=>values.get(key)??null,setItem:(key:string,value:string)=>values.set(key,value)};
    const sections={objects:false,stages:false,characteristics:true,rasters:true,datasets:true,osm:true,rockdev:true,paths:false,environment:true,analysis:true};
    writeMapControlPreferences(storage,{open:true,sections});
    for(const open of [false,true,false,true]){
      writeMapControlPreferences(storage,{open});
      expect(readMapControlPreferences(storage,mobile)).toEqual({open,sections});
    }
    expect(JSON.parse(values.get(MAP_CONTROL_PREFERENCES_KEY)!).sections).toEqual(sections);
    expect(readMapControlPreferences({getItem:()=>null},mobile)).toEqual(readMapControlPreferences(undefined,mobile));
  });
  it('does not import persistent legacy state or removed tool sections into a new session',()=>{
    const values=new Map([['rockdev-map-controls-v1',JSON.stringify({open:false,sections:{objects:false,stages:false,characteristics:true,underlays:true,overlays:true,tools:true}})]]);
    expect(readMapControlPreferences({getItem:key=>values.get(key)??null})).toEqual(readMapControlPreferences(undefined));
    expect(readMapControlPreferences({getItem:()=>JSON.stringify({sections:{tools:true}})}).sections).not.toHaveProperty('tools');
  });
  it('migrates old session headings without changing explicit new choices',()=>{
    const read=(sections:unknown)=>readMapControlPreferences({getItem:()=>JSON.stringify({sections})}).sections;
    expect(read({underlays:true,overlays:true})).toMatchObject({rasters:true,osm:true,rockdev:true,datasets:false});
    expect(read({underlays:true,overlays:true,rasters:false,osm:false})).toMatchObject({rasters:false,osm:false,rockdev:true});
  });
  it('continues with defaults if session storage is disabled or corrupt',()=>{
    const storage={getItem:()=>{throw Error('blocked');},setItem:()=>{throw Error('blocked');}};
    expect(readMapControlPreferences(storage,true)).toEqual(readMapControlPreferences(undefined,true));
    expect(()=>writeMapControlPreferences(storage,{open:true})).not.toThrow();
    expect(()=>writeMapControlPreferences(undefined,{open:true})).not.toThrow();
  });
});

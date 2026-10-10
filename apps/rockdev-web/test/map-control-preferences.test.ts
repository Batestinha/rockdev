import {describe,expect,it} from 'vitest';
import {readMapControlPreferences,writeMapControlPreferences,reopenedMapControlSections} from '../src/map-control-preferences.js';
describe('map control preferences',()=>{
  it('opens desktop with Objects and Stages expanded and Characteristics collapsed; mobile uses a closed surface',()=>{
    expect(readMapControlPreferences(undefined)).toMatchObject({open:true,sections:{objects:true,stages:true,characteristics:false,underlays:false,overlays:false,tools:false}});
    expect(readMapControlPreferences(undefined,true).open).toBe(false);
  });
  it('preserves user choices while merging a change and rejects invalid stored values',()=>{
    let value=JSON.stringify({open:false,sections:{objects:false,underlays:true,stages:'bad'}});
    const storage={getItem:()=>value,setItem:(_key:string,next:string)=>{value=next;}};
    writeMapControlPreferences(storage,{open:true});
    expect(readMapControlPreferences(storage)).toMatchObject({open:true,sections:{objects:false,underlays:true,stages:true}});
    value='{broken';expect(readMapControlPreferences(storage).open).toBe(true);
  });
  it('ignores legacy Characteristics expansion and collapses on every opening without changing other desktop sections',()=>{
    let value=JSON.stringify({sections:{objects:false,characteristics:true,underlays:true}});
    const storage={getItem:()=>value,setItem:(_key:string,next:string)=>{value=next;}};
    const sections=readMapControlPreferences(storage).sections;
    expect(sections).toMatchObject({objects:false,characteristics:false,underlays:true});
    const expanded={...sections,characteristics:true};
    writeMapControlPreferences(storage,{sections:expanded});
    expect(JSON.parse(value).sections.characteristics).toBe(false);
    expect(reopenedMapControlSections(expanded,false)).toEqual(sections);
    expect(reopenedMapControlSections(expanded,true)).toEqual({...sections,objects:true,stages:true});
    expect(expanded.characteristics).toBe(true);
  });
});

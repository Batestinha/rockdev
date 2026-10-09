import {describe,expect,it} from 'vitest';
import {readMapControlPreferences,writeMapControlPreferences} from '../src/map-control-preferences.js';
describe('map control preferences',()=>{
  it('opens desktop and expands all three filters; mobile uses a closed surface',()=>{
    expect(readMapControlPreferences(undefined)).toMatchObject({open:true,sections:{objects:true,stages:true,characteristics:true,underlays:false,overlays:false,tools:false}});
    expect(readMapControlPreferences(undefined,true).open).toBe(false);
  });
  it('preserves user choices while merging a change and rejects invalid stored values',()=>{
    let value=JSON.stringify({open:false,sections:{objects:false,underlays:true,stages:'bad'}});
    const storage={getItem:()=>value,setItem:(_key:string,next:string)=>{value=next;}};
    writeMapControlPreferences(storage,{open:true});
    expect(readMapControlPreferences(storage)).toMatchObject({open:true,sections:{objects:false,underlays:true,stages:true}});
    value='{broken';expect(readMapControlPreferences(storage).open).toBe(true);
  });
});

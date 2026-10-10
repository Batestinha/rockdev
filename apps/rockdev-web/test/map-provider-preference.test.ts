import {describe,it,expect} from 'vitest';
import {readMapProviderPreference,writeMapProviderPreference} from '../src/map-provider-preference.js';

describe('administrator provider preference, actor-bound tab session only',()=>{
  const setup=()=>{const data=new Map<string,string>();return {data,getItem:(key:string)=>data.get(key)??null,setItem:(key:string,value:string)=>{data.set(key,value);}};};
  it('defaults to automatic and remembers both pins and automatic within the actor session',()=>{
    const storage=setup();expect(readMapProviderPreference(storage,'admin')).toBe('automatic');
    for(const value of ['google-maps','cesium-ion','automatic'] as const){
      writeMapProviderPreference(storage,'admin',value);expect(readMapProviderPreference(storage,'admin')).toBe(value);
    }
  });
  it('does not leak an administrator choice into another user or a fresh session',()=>{
    const storage=setup();writeMapProviderPreference(storage,'admin','google-maps');
    expect(readMapProviderPreference(storage,'viewer')).toBe('automatic');
    expect(readMapProviderPreference(storage,undefined)).toBe('automatic');
    expect(readMapProviderPreference(setup(),'admin')).toBe('automatic');
    writeMapProviderPreference(storage,undefined,'cesium-ion');expect(storage.data.size).toBe(1);
  });
  it('treats corrupt or unavailable storage as automatic without preventing browsing',()=>{
    const storage=setup();writeMapProviderPreference(storage,'admin','google-maps');
    for(const key of storage.data.keys())storage.setItem(key,'{"provider":"google-maps","bypass":true}');
    expect(readMapProviderPreference(storage,'admin')).toBe('automatic');
    expect(readMapProviderPreference(undefined,'admin')).toBe('automatic');
    const blocked={getItem:()=>{throw Error('blocked');},setItem:()=>{throw Error('blocked');}};
    expect(readMapProviderPreference(blocked,'admin')).toBe('automatic');
    expect(()=>writeMapProviderPreference(blocked,'admin','google-maps')).not.toThrow();
  });
});

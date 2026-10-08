import {describe,it,expect} from 'vitest';
import {rememberMapPanelSelection,mapPanelSelectionKey,type MapPanelSelection} from '../src/map-selection-history.js';
const place=(placeId:string):MapPanelSelection=>({kind:'PLACE',placeId});
describe('map panel selection history',()=>{
  it('keeps successive containers for Back without treating repeated selection as navigation',()=>{
    const area=place('area'),sector=place('sector'),boulder=place('boulder');
    let history=rememberMapPanelSelection([],undefined,area);
    history=rememberMapPanelSelection(history,area,sector);
    history=rememberMapPanelSelection(history,sector,sector);
    history=rememberMapPanelSelection(history,sector,boulder);
    expect(history.pop()).toEqual(sector);expect(history.pop()).toEqual(area);expect(history.pop()).toBeUndefined();
  });
  it('retains the cluster snapshot when entering a candidate',()=>{
    const group:MapPanelSelection={kind:'CANDIDATE_GROUP',group:{choice:{ids:['a','b'],coordinate:[-9,38],zoom:17},candidates:[]}};
    const history=rememberMapPanelSelection([],group,{kind:'CANDIDATE',candidateId:'a'});
    expect(history.pop()).toBe(group);expect(mapPanelSelectionKey(group)).toBe('candidates:a,b');
    expect(mapPanelSelectionKey({kind:'CANDIDATE',candidateId:'a'})).not.toBe(mapPanelSelectionKey(place('a')));
  });
  it('bounds the history without mutating the previous stack',()=>{
    const old=Array.from({length:60},(_,i)=>place(String(i)));
    const next=rememberMapPanelSelection(old,place('60'),place('61'));
    expect(next).toHaveLength(50);expect(next[0]).toEqual(place('11'));expect(next.at(-1)).toEqual(place('60'));
    expect(old).toHaveLength(60);
  });
});

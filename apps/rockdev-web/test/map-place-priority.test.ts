import {describe,it,expect} from 'vitest';
import type {RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {isHumanMapPlace,mapPlacePriority,priorityMapPlaceId} from '../src/map-place-priority.js';
const place=(placeId:string,source:RockdevPlaceV4['source'],lifecycle:RockdevPlaceV4['lifecycle']='POTENTIAL_UNVISITED')=>
  ({placeId,source,lifecycle} as RockdevPlaceV4);
describe('human place map priority',()=>{
  it('does not demote human-promoted places because their original source was the detector',()=>{
    const untouched=place('untouched','DETECTOR'),promoted=place('promoted','DETECTOR','DEVELOPMENT_STARTED'),human=place('human','DIRECT');
    expect(isHumanMapPlace(untouched)).toBe(false);expect(isHumanMapPlace(promoted)).toBe(true);expect(isHumanMapPlace(human)).toBe(true);
    expect(mapPlacePriority(promoted)).toBe(mapPlacePriority(human));
    expect(mapPlacePriority(promoted)).toBeGreaterThan(mapPlacePriority(untouched,true));
    expect(mapPlacePriority(untouched)).toBeGreaterThan(110); // selected candidate cluster
  });
  it('chooses human work even if hit-testing reports an untouched detector place first',()=>{
    const places=[place('automatic','DETECTOR'),place('promoted','DETECTOR','DEVELOPMENT_STARTED')];
    expect(priorityMapPlaceId(places,[{properties:{id:'missing'}},{properties:{id:'automatic'}},{properties:{id:'promoted'}}])).toBe('promoted');
    expect(priorityMapPlaceId(places,[{properties:null}])).toBeUndefined();
  });
});

import {describe,expect,it} from 'vitest';
import type {RockdevPlaceFeedResponse} from '@topomare/rockdev-contracts';
import {insertCreatedPlace,removeDeletedPlace} from '../src/place-feed-updates.js';

type Feed=RockdevPlaceFeedResponse;
const place=(placeId:string,name=placeId)=>({placeId,name} as Feed['places'][number]);
const feed=(...places:Feed['places']):Feed=>({schemaVersion:5,contract:'topomare.rockdev.places.v5',truncated:true,places});

describe('place mutations during pending map transitions',()=>{
  it('replays creation over the same base without allocating another feed',()=>{
    const original=feed(place('old')),created=place('new'),update=insertCreatedPlace(created),next=update(original);
    for(let replay=0;replay<60;replay++)expect(update(original)).toBe(next);
    expect(next?.places).toEqual([created,...original.places]);
    expect(next?.truncated).toBe(true);expect(original.places.map(p=>p.placeId)).toEqual(['old']);
    expect(update(next)).toBe(next);expect(update(undefined)).toBeUndefined();
  });
  it('rebases over newer viewport data without losing its places or duplicating the created place',()=>{
    const old=feed(place('old')),created=place('new','created'),update=insertCreatedPlace(created);
    const first=update(old),newer=feed(place('new','stale'),place('other')),rebased=update(newer);
    expect(rebased).not.toBe(first);expect(rebased?.places).toEqual([created,newer.places[1]]);
    expect(update(old)).toBe(first);expect(update(newer)).toBe(rebased);
  });
  it('keeps caches operation-local and preserves later mutations',()=>{
    const original=feed(place('old')),firstPlace=place('one'),secondPlace=place('two');
    const first=insertCreatedPlace(firstPlace)(original),second=insertCreatedPlace(secondPlace)(first);
    expect(second?.places).toEqual([secondPlace,firstPlace,...original.places]);
  });
  it('replays deletion stably and preserves an unchanged feed',()=>{
    const original=feed(place('remove'),place('keep')),update=removeDeletedPlace('remove'),next=update(original);
    for(let replay=0;replay<60;replay++)expect(update(original)).toBe(next);
    expect(next?.places.map(p=>p.placeId)).toEqual(['keep']);expect(next?.truncated).toBe(true);
    expect(update(next)).toBe(next);expect(update(undefined)).toBeUndefined();
    const newer=feed(place('fresh'),place('remove'));expect(update(newer)?.places.map(p=>p.placeId)).toEqual(['fresh']);
    expect(original.places).toHaveLength(2);
  });
});

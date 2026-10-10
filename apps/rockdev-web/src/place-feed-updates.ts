import type {RockdevPlaceFeedResponse} from '@topomare/rockdev-contracts';

type Feed = RockdevPlaceFeedResponse;
type Place = Feed['places'][number];

/** React can replay an urgent mutation over the same base while a viewport
 * transition is pending. Keep that replay referentially stable: allocating a
 * new feed on every replay retriggers descendant layout effects and can starve
 * the transition until React's nested-update limit. Each dispatched operation
 * owns a weak cache; a different (newer) feed is still transformed independently.
 */
function replayStable(transform:(feed:Feed)=>Feed):(feed:Feed|undefined)=>Feed|undefined {
  const results=new WeakMap<Feed,Feed>();
  return feed=>{
    if(!feed)return feed;
    const cached=results.get(feed);
    if(cached)return cached;
    const next=transform(feed);results.set(feed,next);return next;
  };
}

export const insertCreatedPlace=(place:Place)=>replayStable(feed=>{
  if(feed.places[0]===place&&!feed.places.slice(1).some(item=>item.placeId===place.placeId))return feed;
  return {...feed,places:[place,...feed.places.filter(item=>item.placeId!==place.placeId)]};
});

export const removeDeletedPlace=(placeId:string)=>replayStable(feed=>{
  if(!feed.places.some(item=>item.placeId===placeId))return feed;
  return {...feed,places:feed.places.filter(item=>item.placeId!==placeId)};
});

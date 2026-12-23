import {overlapsDiscoveryGroup} from '../src/maplibre-map-hits.js';
import {describe,it,expect} from 'vitest';
import {collectMapHits,mapHitBounds,osmMapHit,reconcileMapHitCollection,refreshMapHit,type MapHit} from '../src/map-hits.js';
const point=(id:string,coordinate=[0,0]):MapHit=>({key:'place:'+id,kind:'PLACE',id,name:id,objectType:'BOULDER',geometry:{type:'Point',coordinates:coordinate}});
describe('shared typed map hits',()=>{
  it('distinguishes overlapping markers from repeated group artwork and scan coverage',()=>{
    const group={source:'rockdev-detector-candidates',properties:{nodeKey:'cluster'}};
    expect(overlapsDiscoveryGroup('cluster',[group,group,{source:'rockdev-scan-coverage'}])).toBe(false);
    for(const marker of [{source:'rockdev-search-areas',properties:{placeId:'a'}},
      {source:'rockdev-places'}, {...group,properties:{nodeKey:'other'}}]){
      expect(overlapsDiscoveryGroup('cluster',[group,marker])).toBe(true);
    }
  });
  it('deduplicates marker/outline hits and the casing/fill of the same OSM way',()=>{
    const road=osmMapHit('ROAD','a',{type:'LineString',coordinates:[[0,0],[1,1]]},{osmWayId:'23',name:'Road'});
    const trail=osmMapHit('TRAIL','b',road.geometry,{osmWayId:'23'});
    expect(collectMapHits([point('a'),point('a'),road,trail]).hits.map(hit=>hit.key)).toEqual(['place:a','osm:way:23']);
  });
  it('does not merge anonymous features at different locations',()=>{
    const a=osmMapHit('POI','',{type:'Point',coordinates:[0,0]},{}),b=osmMapHit('POI','',{type:'Point',coordinates:[1,1]},{});
    expect(collectMapHits([a,a,b]).hits).toHaveLength(2);
  });
  it('bounds a cluster without silently claiming it is complete',()=>{
    const collection=collectMapHits(Array.from({length:1002},(_,i)=>point(String(i))));
    expect(collection.hits).toHaveLength(1000);expect(collection.truncated).toBe(true);
  });
  it('removes stale entries without selecting a replacement or changing camera hints',()=>{
    const original=collectMapHits([point('a'),point('b')],{coordinate:[4,3],zoom:17,contextPlaceId:'sector'});
    expect(reconcileMapHitCollection(original,hit=>hit)).toBe(original);
    const next=reconcileMapHitCollection(original,hit=>hit.id==='b'?hit:undefined);
    expect(next.hits.map(hit=>hit.id)).toEqual(['b']);expect(next.coordinate).toEqual([4,3]);expect(next.contextPlaceId).toBe('sector');
    expect(reconcileMapHitCollection(next,()=>undefined).hits).toEqual([]);
  });
  it('fits the complete geometry only for an explicit Zoom to separate action',()=>{
    expect(mapHitBounds([point('a',[-9,38]),point('b',[-8,40])])).toEqual([[-9,38],[-8,40]]);
  });
  it('refreshes edited source facts and geometry without selecting another result',()=>{
    const original={...point('a'),activate:()=>{}};
    expect(refreshMapHit(original,point('a'))).toBe(original);
    const changed=refreshMapHit(original,{...point('a',[5,7]),name:'Renamed',stage:'Development'});
    expect(changed).toMatchObject({key:'place:a',name:'Renamed',stage:'Development',geometry:{coordinates:[5,7]}});
    expect(changed?.activate).toBe(original.activate);expect(refreshMapHit(original,undefined)).toBeUndefined();
  });
});

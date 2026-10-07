import {describe,expect,it} from 'vitest';
import {GoogleClusterIdentity} from '../src/google-cluster-identity.js';
import {googleMarkerClusterIndex,googleMarkerClusters,googleClusterLeafIds} from '../src/google-map-clusters.js';

describe('Google cluster renderer identity',()=>{
  it('retains the same marker when pagination changes Supercluster IDs and counts',()=>{
    const tracker=new GoogleClusterIdentity();
    const points=Array.from({length:30},(_,n)=>({type:'Feature' as const,geometry:{type:'Point' as const,
      coordinates:[-9.09+n*.000001,38.44]},properties:{id:String(n),selected:false}}));
    const snapshot=(size:number)=>{const index=googleMarkerClusterIndex(points.slice(0,size),30,19);
      const clusters=googleMarkerClusters(index,[-10,38,-8,39],15).filter(c=>c.kind==='cluster');
      return {ids:clusters.map(c=>c.clusterId),keys:tracker.reconcile(clusters.map(c=>({members:googleClusterLeafIds(index,c.clusterId)})))};};
    const first=snapshot(5),next=snapshot(30);
    expect(next.ids).not.toEqual(first.ids);expect(next.keys).toEqual(first.keys);
  });
  it('retains unaffected clusters through reordering and new clusters',()=>{
    const tracker=new GoogleClusterIdentity(),first=tracker.reconcile([{members:['a','b']},{members:['c','d']}]);
    const next=tracker.reconcile([{members:['c','d','e']},{members:['new-1','new-2']},{members:['b','a']}]);
    expect(next[0]).toBe(first[1]);expect(next[2]).toBe(first[0]);expect(new Set(next).size).toBe(3);
  });
  it('uses one-to-one greatest-overlap identity when clusters merge or split',()=>{
    const tracker=new GoogleClusterIdentity(),first=tracker.reconcile([{members:['a','b','c']},{members:['d','e']}]);
    const merged=tracker.reconcile([{members:['a','b','c','d','e']}]);expect(merged).toEqual([first[0]]);
    const split=tracker.reconcile([{members:['a','b']},{members:['c','d','e']}]);
    expect(split[1]).toBe(merged[0]);expect(split[0]).not.toBe(split[1]);
  });
  it('does not reuse identities for unrelated candidates or hidden layers',()=>{
    const tracker=new GoogleClusterIdentity(),first=tracker.reconcile([{members:['a','b']}]);
    expect(tracker.reconcile([{members:['c','d']}])).not.toEqual(first);
    tracker.clear();expect(tracker.reconcile([{members:['a','b']}])).not.toEqual(first);
  });
});

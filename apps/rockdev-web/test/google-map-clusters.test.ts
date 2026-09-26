import { describe, expect, it } from "vitest";
import {
  GOOGLE_CANDIDATE_CLUSTER_MAX_ZOOM, GOOGLE_CANDIDATE_CLUSTER_RADIUS,
  GOOGLE_PLACE_CLUSTER_MAX_ZOOM, GOOGLE_PLACE_CLUSTER_RADIUS,
  googleClusterLeafIds, googleMarkerClusterIndex, googleMarkerClusters,
  type GoogleClusterPointProperties,
} from "../src/google-map-clusters.js";

const bounds:GeoJSON.BBox=[-9.2,38.3,-9,38.6];
function point(id:string,lng:number,lat:number,selected=false):GeoJSON.Feature<GeoJSON.Point,GoogleClusterPointProperties>{
  return {type:'Feature',geometry:{type:'Point',coordinates:[lng,lat]},properties:{id,selected}};
}

describe('Google 3D marker clustering',()=>{
  const points=[point('one',-9.091,38.441,true),point('two',-9.09105,38.44104),point('three',-9.0911,38.44108)];

  it('matches the candidate cluster radius, selection aggregate, leaves, and zoom cutoff',()=>{
    const index=googleMarkerClusterIndex(points,GOOGLE_CANDIDATE_CLUSTER_RADIUS,GOOGLE_CANDIDATE_CLUSTER_MAX_ZOOM);
    const grouped=googleMarkerClusters(index,bounds,15);
    expect(grouped).toHaveLength(1);expect(grouped[0]).toMatchObject({kind:'cluster',count:3,selected:true});
    if(grouped[0]?.kind!=='cluster')throw new Error('expected candidate cluster');
    expect(new Set(googleClusterLeafIds(index,grouped[0].clusterId))).toEqual(new Set(['one','two','three']));
    expect(index.getClusterExpansionZoom(grouped[0].clusterId)).toBeGreaterThan(15);
    expect(GOOGLE_CANDIDATE_CLUSTER_MAX_ZOOM).toBe(19);
    expect(googleMarkerClusters(index,bounds,20).map(result=>result.kind)).toEqual(['point','point','point']);
  });

  it('uses the earlier place expansion cutoff independently of candidates',()=>{
    const places=googleMarkerClusterIndex(points,GOOGLE_PLACE_CLUSTER_RADIUS,GOOGLE_PLACE_CLUSTER_MAX_ZOOM);
    const candidates=googleMarkerClusterIndex(points,GOOGLE_CANDIDATE_CLUSTER_RADIUS,GOOGLE_CANDIDATE_CLUSTER_MAX_ZOOM);
    expect(googleMarkerClusters(places,bounds,16)).toHaveLength(1);
    expect(googleMarkerClusters(places,bounds,17).every(result=>result.kind==='point')).toBe(true);
    expect(googleMarkerClusters(candidates,bounds,18).some(result=>result.kind==='cluster')).toBe(true);
    expect(googleMarkerClusters(candidates,bounds,18).length).toBeLessThan(points.length);
  });
});

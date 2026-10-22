import {describe,expect,it} from 'vitest';
import type {DiscoveryMapMarker,RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {mapOpportunities,opportunityChoice,opportunityGeoJson,opportunityHit} from '../src/map-opportunities.js';
import {googleMarkerClusterIndex,googleMarkerClusters,googleClusterLeafIds} from '../src/google-map-clusters.js';

const point={type:'Point' as const,coordinates:[-9,39] as [number,number]};
const area={placeId:'shared-id',kind:'SEARCH_AREA',name:'Hand-drawn area',labelPoint:point,lifecycle:'POTENTIAL_UNVISITED',
  footprint:{type:'Polygon',coordinates:[[[-9,39],[-8.99,39],[-9,39.01],[-9,39]]]},parentPlaceId:null} as RockdevPlaceV4;
const boulder={...area,placeId:'saved-boulder',kind:'BOULDER',location:point,featureKind:'BOULDER'} as RockdevPlaceV4;
const candidates:DiscoveryMapMarker[]=([{candidateId:'shared-id',candidateKind:'BOULDER'},{candidateId:'cluster',candidateKind:'SCOUTING_AREA',areaType:'COMPLEX_CLUSTER'},
  {candidateId:'bedrock',candidateKind:'SCOUTING_AREA',areaType:'EXPOSED_BEDROCK'},{candidateId:'rockfall',candidateKind:'CLIFF_TO_APRON'}] as const)
  .map(item=>({...item,objectId:'00000000-0000-4000-8000-000000000001',geologicalDecision:'NO_VETO',status:'UNREVIEWED',location:point,modalities:['LIDAR'],score:.9}));

describe('opportunity clusters',()=>{
  it('does not invent a map position for an imported unlocated search area',()=>{
    const unlocated={...area,labelPoint:null} as RockdevPlaceV4;
    expect(mapOpportunities([unlocated],[])).toEqual([]);
    expect(opportunityGeoJson([unlocated],[]).features).toEqual([]);
  });
  it('combines every opportunity type, preserves record identities and excludes development boulders',()=>{
    const items=mapOpportunities([area,boulder],candidates);
    expect(items).toHaveLength(5);expect(new Set(items.map(item=>item.key)).size).toBe(5);
    const index=googleMarkerClusterIndex(items.map(item=>({type:'Feature',geometry:{type:'Point',coordinates:item.coordinate},properties:{id:item.key,selected:false}})),30,20);
    for(const zoom of [8,12,16,20]){
      const clusters=googleMarkerClusters(index,[-10,38,-8,40],zoom);
      expect(clusters).toHaveLength(1);expect(clusters[0]).toMatchObject({kind:'cluster',count:5});
      if(clusters[0]?.kind==='cluster')expect(googleClusterLeafIds(index,clusters[0].clusterId).sort()).toEqual(items.map(item=>item.key).sort());
    }
    expect(googleMarkerClusters(index,[-10,38,-8,40],21).every(item=>item.kind==='point')).toBe(true);
    expect(opportunityChoice(items,point.coordinates,21)).toEqual({ids:candidates.map(c=>c.candidateId),placeIds:['shared-id'],coordinate:point.coordinates,zoom:21});
    expect(items.map(opportunityHit).map(hit=>hit.key)).toEqual(items.map(item=>item.key));
  });
  it('keeps saved search areas when machine data is hidden and selects only the intended record',()=>{
    const data=opportunityGeoJson([area,boulder],candidates,area.placeId,undefined);
    expect(data.features.filter(f=>f.properties?.selected).map(f=>f.id)).toEqual(['place:shared-id']);
    const hidden=opportunityGeoJson([area],candidates,undefined,undefined,false);
    expect(hidden.features).toHaveLength(1);expect(hidden.features[0]?.properties?.placeId).toBe('shared-id');
    expect(opportunityGeoJson([],candidates,undefined,undefined,false).features).toEqual([]);
  });
});

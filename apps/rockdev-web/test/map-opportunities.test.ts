import {describe,expect,it} from 'vitest';
import type {DiscoveryMapMarker,RockdevPlaceV4} from '@topomare/rockdev-contracts';
import {candidateOpportunityGeoJson,mapCandidateOpportunities,mapOpportunities,mapSearchAreas,opportunityChoice,opportunityHit,searchAreaGeoJson} from '../src/map-opportunities.js';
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
    expect(searchAreaGeoJson([unlocated]).features).toEqual([]);
  });
  it('lists both families for panels, preserves record identities and excludes development boulders',()=>{
    const items=mapOpportunities([area,boulder],candidates);
    expect(items).toHaveLength(5);expect(new Set(items.map(item=>item.key)).size).toBe(5);
    expect(opportunityChoice(items,point.coordinates,21)).toEqual({ids:candidates.map(c=>c.candidateId),placeIds:['shared-id'],coordinate:point.coordinates,zoom:21});
    expect(items.map(opportunityHit).map(hit=>hit.key)).toEqual(items.map(item=>item.key));
  });
  it('clusters search areas and opportunities apart, even at one point (user, 2026-11-13)',()=>{
    const cliffSearch={...area,placeId:'cliff-search',prospect:{origin:'MANUAL',target:'CLIFFS'}} as unknown as RockdevPlaceV4;
    const searchAreas=mapSearchAreas([area,cliffSearch,boulder]),opportunities=mapCandidateOpportunities(candidates);
    expect(searchAreas.map(item=>item.key)).toEqual(['place:shared-id','place:cliff-search']);
    expect(opportunities.map(item=>item.key)).toEqual(candidates.map(c=>'candidate:'+c.candidateId));
    const index=(items:typeof searchAreas)=>googleMarkerClusterIndex(items.map(item=>({type:'Feature',geometry:{type:'Point',coordinates:item.coordinate},properties:{id:item.key,selected:false}})),30,20);
    const searchIndex=index(searchAreas),opportunityIndex=index(opportunities);
    for(const zoom of [8,12,16,20]){
      // Boulder and cliff searches share one group; the opportunities at the same spot form their own.
      const searchClusters=googleMarkerClusters(searchIndex,[-10,38,-8,40],zoom),opportunityClusters=googleMarkerClusters(opportunityIndex,[-10,38,-8,40],zoom);
      expect(searchClusters).toHaveLength(1);expect(searchClusters[0]).toMatchObject({kind:'cluster',count:2});
      expect(opportunityClusters).toHaveLength(1);expect(opportunityClusters[0]).toMatchObject({kind:'cluster',count:4});
      if(searchClusters[0]?.kind==='cluster')expect(googleClusterLeafIds(searchIndex,searchClusters[0].clusterId).sort()).toEqual(['place:cliff-search','place:shared-id']);
      if(opportunityClusters[0]?.kind==='cluster')expect(googleClusterLeafIds(opportunityIndex,opportunityClusters[0].clusterId).every(id=>id.startsWith('candidate:'))).toBe(true);
    }
    expect(googleMarkerClusters(opportunityIndex,[-10,38,-8,40],21).every(item=>item.kind==='point')).toBe(true);
    expect(mapCandidateOpportunities(candidates,false)).toEqual([]);
  });
  it('keeps saved search areas when machine data is hidden and selects only the intended record',()=>{
    const areas=searchAreaGeoJson([area,boulder],area.placeId);
    expect(areas.features.map(f=>f.id)).toEqual(['place:shared-id']);
    expect(areas.features.filter(f=>f.properties?.selected).map(f=>f.id)).toEqual(['place:shared-id']);
    const machine=candidateOpportunityGeoJson(candidates,'shared-id');
    expect(machine.features.map(f=>f.id)).toEqual(candidates.map(c=>'candidate:'+c.candidateId));
    expect(machine.features.every(f=>f.properties?.placeId===undefined)).toBe(true);
    expect(machine.features.filter(f=>f.properties?.selected).map(f=>f.id)).toEqual(['candidate:shared-id']);
    expect(candidateOpportunityGeoJson(candidates,undefined,false).features).toEqual([]);
  });
});

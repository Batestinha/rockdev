import {describe,expect,it} from 'vitest';
import {locateAdministrativeAreas,resolveAdministrativeAreas} from '@topomare/rockexplorer/map/administrative-areas';
import type {DiscoveryMapSummary} from '@topomare/rockdev-contracts';
import {retainDiscoveryAssignments,type DiscoveryLocations,type LocatedDiscovery} from '../src/discovery-assignments.js';
import {discoveryMapModel} from '../src/discovery-map.js';

const pt={country:'country:PT',region:'region:nuts:PT1A'};
const position:[number,number]=[-9.39,38.79];
const request=(points:DiscoveryLocations['points']=new Map(),identities:DiscoveryLocations['identities']=new Map(),language='en'):DiscoveryLocations=>
  ({points,identities,language,signature:JSON.stringify([[...points],[...identities],language])});
const complete=async (request:DiscoveryLocations):Promise<LocatedDiscovery>=>({request,assignments:new Map([
  ...await locateAdministrativeAreas(request.points,request.language),...await resolveAdministrativeAreas(request.identities,request.language),
])});

describe('discovery assignment refresh without removing existing administrative groups',()=>{
  it('keeps country totals visible immediately when viewport cells, counts and centroids change',async()=>{
    const before=await complete(request(new Map([['place:one',position]]),new Map<string,{country:string;region:string|null}>([
      ['cell:old',pt],['area:country:PT',{country:pt.country,region:null}],['area:'+pt.region,pt],
    ])));
    const after=request(before.request.points,new Map<string,{country:string;region:string|null}>([
      ['cell:new',pt],['area:country:PT',{country:pt.country,region:null}],['area:'+pt.region,pt],
    ]));
    const refresh=retainDiscoveryAssignments(after,before);
    expect(refresh.points.size+refresh.identities.size).toBe(0);
    expect(refresh.assignments.has('cell:old')).toBe(false);
    const summary:DiscoveryMapSummary={schemaVersion:1,contract:'topomare.rockdev.discovery-map-summary.v1',revision:'new',exact:true,
      total:299,candidates:null,areas:[{id:'country:PT',country:'country:PT',count:40001},{id:pt.region,country:pt.country,count:9001}],
      cells:[{key:'new',point:[-9.2,38.8],bounds:[-9.5,38.5,-9,39],...pt,count:299}]};
    const model=discoveryMapModel({hierarchyPlaces:[],showDetectorCandidates:true,discoverySummary:summary},refresh.assignments);
    expect(model.nodes(3)).toEqual([expect.objectContaining({count:40001,area:expect.objectContaining({id:'country:PT'})})]);
    expect(model.features(3).OPPORTUNITY.features[0]?.properties?.point_count).toBe(40001);
  });
  it('resolves only added or moved coordinates without assigning a moved point to its old region',async()=>{
    const before=await complete(request(new Map([['place:stable',position],['place:moved',position]])));
    const after=request(new Map([['place:stable',position],['place:moved',[-3.7,40.4]],['place:new',[-8,41]]]));
    const refresh=retainDiscoveryAssignments(after,before);
    expect([...refresh.points.keys()]).toEqual(['place:moved','place:new']);
    expect([...refresh.assignments.keys()]).toEqual(['place:stable']);
  });
  it('removes filtered keys so their countries and regions cannot influence remaining groups',async()=>{
    const before=await complete(request(new Map([['place:removed',position]]),new Map([['cell:removed',pt],['area:'+pt.region,pt]])));
    const refresh=retainDiscoveryAssignments(request(),before);
    expect(refresh.assignments.size).toBe(0);
    expect(refresh.points.size+refresh.identities.size).toBe(0);
  });
  it('does not repeatedly locate completed points outside administrative coverage',async()=>{
    const before=await complete(request(new Map([['ocean',[-140,-40]]]),new Map([['unknown',{country:null,region:null}]])));
    expect(before.assignments.size).toBe(0);
    const refresh=retainDiscoveryAssignments(before.request,before);
    expect(refresh.points.size+refresh.identities.size).toBe(0);
  });
  it('keeps valid groups while refreshing their language',async()=>{
    const before=await complete(request(new Map([['place:one',position]]),new Map([['cell:one',pt]])));
    const after=request(before.request.points,before.request.identities,'pt');
    const refresh=retainDiscoveryAssignments(after,before);
    expect(refresh.assignments).toEqual(before.assignments);
    expect(refresh.points.size).toBe(1);
    expect(refresh.identities.size).toBe(1);
  });
  it('does not give a new region the previous assignment of a reused cell key',async()=>{
    const before=await complete(request(new Map(),new Map([['cell:one',pt],['cell:stable',pt]])));
    const next={country:'country:ES',region:'region:nuts:ES30'};
    const refresh=retainDiscoveryAssignments(request(new Map(),new Map([['cell:one',next],['cell:stable',pt]])),before);
    expect([...refresh.identities]).toEqual([['cell:one',next]]);
    expect([...refresh.assignments.keys()]).toEqual(['cell:stable']);
  });
});

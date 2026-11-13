import {describe,expect,it} from 'vitest';
import {locateAdministrativeAreas,resolveAdministrativeAreas} from '@topomare/rockexplorer/map/administrative-areas';
import {buildMapNodesV1} from '@topomare/rockexplorer/map/hierarchy';
import {parseDiscoveryGroupImageId} from '@topomare/rockexplorer/map/group-artwork';
import {containerZoomSteps} from '@topomare/rockexplorer/map/container-zoom';
import type {DiscoveryMapMarker,DiscoveryMapSummary} from '@topomare/rockdev-contracts';
import type {RockdevPlaceV4} from '../src/current-places.js';
import {discoveryMapModel} from '../src/discovery-map.js';

const position:[number,number]=[-9.39,38.79];
const search={placeId:'search',kind:'SEARCH_AREA',parentPlaceId:null,name:'Search',labelPoint:{type:'Point',coordinates:position},lifecycle:'POTENTIAL_UNVISITED'} as RockdevPlaceV4;
const candidate={candidateId:'candidate',objectId:'object',candidateKind:'BOULDER',status:'UNREVIEWED',location:{type:'Point',coordinates:position},score:.9,modalities:['LIDAR'],geologicalDecision:'NO_VETO'} as DiscoveryMapMarker;
const summary:DiscoveryMapSummary={schemaVersion:1,contract:'topomare.rockdev.discovery-map-summary.v1',revision:'1',exact:true,total:250,candidates:null,
  areas:[{id:'country:PT',country:'country:PT',count:40000},{id:'region:nuts:PT1A',country:'country:PT',count:9000}],
  cells:[{key:'local',point:position,bounds:[...position,...position],country:'country:PT',region:'region:nuts:PT1A',count:250}]};

describe('the discovery presentation shared by 2D, Google and Cesium',()=>{
  it('opens and closes all country families at the viewport fit boundary after a screen resize',async()=>{
    const assignments=await locateAdministrativeAreas(new Map([['place:search',position],['cell:local',position]]));
    const area=assignments.get('place:search')!,place={...search,kind:'REGION',placeId:'place',administrative:area} as RockdevPlaceV4&{administrative:typeof area};
    for(const entry of summary.areas)assignments.set('area:'+entry.id,area);
    const model=discoveryMapModel({hierarchyPlaces:[place,search],discoverySummary:summary,showDetectorCandidates:true},assignments);
    const [w,s,e,n]=area.country.openBounds;
    for(const screen of [{width:390,height:740},{width:1748,height:880}]){
      const view={west:-30,south:30,east:5,north:50,containerScreen:screen},steps=containerZoomSteps([[w,s],[e,n]],screen)!;
      for(const zoom of [steps.close,steps.open,steps.close]){
        const closed=zoom===steps.close,main=buildMapNodesV1(model.places,zoom,view,undefined,model.hierarchyOptions);
        expect(main.some(node=>node.key==='area:country:PT')).toBe(closed);
        expect(model.nodes(zoom,undefined,view).some(node=>node.area?.id==='country:PT')).toBe(closed);
        const features=model.features(zoom,undefined,undefined,undefined,view);
        expect(features.OPPORTUNITY.features.some(feature=>String(feature.properties?.nodeKey).includes('country:PT'))).toBe(closed);
      }
    }
  });
  it('opens three separate country markers together, using complete country totals and side slots',async()=>{
    const assignments=await locateAdministrativeAreas(new Map([['place:search',position],['cell:local',position]]));
    const area=assignments.get('place:search')!;
    for(const entry of summary.areas)assignments.set('area:'+entry.id,area);
    const place={...search,kind:'REGION',placeId:'place',administrative:area} as RockdevPlaceV4&{administrative:typeof area};
    const model=discoveryMapModel({hierarchyPlaces:[place,search],discoverySummary:summary,showDetectorCandidates:true},assignments);
    const nodes=model.nodes(3);
    expect(nodes.map(n=>[n.family,n.count,n.offset])).toEqual([['CANDIDATE',40000,[38,0]],['SEARCH_AREA',1,[-38,0]]]);
    const main=buildMapNodesV1(model.places,3,undefined,undefined,model.hierarchyOptions).find(n=>n.key==='area:country:PT')!;
    expect(nodes.every(n=>n.nextExpansionZoom===main.nextExpansionZoom)).toBe(true);
    expect(model.nodes(main.nextExpansionZoom!).every(n=>n.area?.id!=='country:PT')).toBe(true);
    const features=model.features(3);
    expect(features.OPPORTUNITY.features[0]!.properties?.point_count).toBe(40000);
    expect(features.OPPORTUNITY.features[0]!.properties?.cluster_id).toBeUndefined();
    expect(parseDiscoveryGroupImageId(features.OPPORTUNITY.features[0]!.properties?.iconId)).toMatchObject({family:'OPPORTUNITY',label:'40k'});
  });
  it('retains a complete administrative marker when the camera sees its label but no leaves',async()=>{
    const identities=new Map(summary.areas.map(a=>['area:'+a.id,{country:a.country,region:a.id.startsWith('region:')?a.id:null}]));
    const assignments=await resolveAdministrativeAreas(identities);
    const model=discoveryMapModel({hierarchyPlaces:[],showDetectorCandidates:true,discoverySummary:{...summary,cells:[],total:0}},assignments);
    expect(model.nodes(3)).toEqual([expect.objectContaining({family:'CANDIDATE',count:40000,area:expect.objectContaining({id:'country:PT'})})]);
  });
  it('marks provisional totals, and opens even a singleton server cell before allowing selection',()=>{
    const model=discoveryMapModel({hierarchyPlaces:[],showDetectorCandidates:true,discoverySummary:{...summary,exact:false,areas:[],cells:[{...summary.cells![0]!,count:1}]}});
    const node=model.nodes(15)[0]!;
    expect(node).toMatchObject({kind:'GROUP',count:1,nextExpansionZoom:16});
    expect(model.choice(node)).toMatchObject({ids:[],zoom:16});
    expect(model.choice(node).coordinate[0]).toBeCloseTo(position[0],9);
    expect(parseDiscoveryGroupImageId(model.features(15).OPPORTUNITY.features[0]!.properties?.iconId)).toMatchObject({label:'~1'});
    expect(model.nodes(22)[0]?.nextExpansionZoom).toBeNull();
  });
  it('keeps a coincident group selectable at maximum zoom and resolves its real member identities',()=>{
    const model=discoveryMapModel({hierarchyPlaces:[search],showDetectorCandidates:true,detectorCandidates:[candidate,{...candidate,candidateId:'second'}]});
    const node=model.nodes(22).find(n=>n.family==='CANDIDATE')!;
    expect(node.nextExpansionZoom).toBeNull();
    expect(model.choice(node).ids).toEqual(['candidate','second']);
    expect(model.nodes(22).find(n=>n.family==='SEARCH_AREA')?.kind).toBe('SINGLE');
  });
});

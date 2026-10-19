import {describe,expect,it} from 'vitest';
import {trailGeometryFromSections,trailLength,trailOsmStatus,trailSectionsConnected} from '../src/rockdev-trails.js';
import type {ApproachSection} from '../src/approach-network.js';
import type {PathSectionMetadata} from '../src/path-evidence.js';

const at='2026-10-19T00:00:00.000Z',coordinates:[number,number][]=[[-9,38],[-8.999,38.001]];
const ids=['11111111-1111-4111-8111-111111111111','22222222-2222-4222-8222-222222222222','33333333-3333-4333-8333-333333333333'];
function metadata(segmentId:string,ready:boolean):PathSectionMetadata{return {schemaVersion:1,segmentId,revision:1,classification:ready?'PHYSICAL_PATH':'UNVERIFIED',
  sources:[{sourceId:'own-gps',edition:'original',kind:'GPS',permission:'ALLOWED',recordedAt:at}],
  evidence:ready?{method:'GPS',surveyedAt:'2026-10-17',notes:'',photoIds:[]}:{method:'UNKNOWN',notes:'',photoIds:[]},
  attributes:ready?{highway:'path'}:{},derivedFrom:[]};}
const free=(segmentId:string,ready=false,extra:Partial<Extract<ApproachSection,{mode:'FREE'}>>={}):ApproachSection=>({mode:'FREE',coordinates,path:metadata(segmentId,ready),...extra});

describe('trail OpenStreetMap status',()=>{
  it('reports a new unverified trail as RockDev with what is missing for a contribution',()=>{
    const status=trailOsmStatus([free(ids[0]!)],[]);
    expect(status.status).toBe('ROCKDEV');expect(status.ready).toBe(false);
    expect(status.missing[0]!.segmentId).toBe(ids[0]);expect(status.missing[0]!.issues.length).toBeGreaterThan(1);
  });
  it('is ready once every RockDev section has its contribution facts',()=>{
    expect(trailOsmStatus([free(ids[0]!,true)],[])).toMatchObject({status:'ROCKDEV',ready:true,missing:[]});
  });
  it('tracks open contributions, refresh confirmation and mixed trails',()=>{
    expect(trailOsmStatus([free(ids[0]!,true)],[{id:ids[2]!,segmentIds:[ids[0]!]}])).toMatchObject({status:'IN_CONTRIBUTION',contributionIds:[ids[2]]});
    expect(trailOsmStatus([free(ids[0]!,true,{backing:'AWAITING_REFRESH'})],[]).status).toBe('AWAITING_REFRESH');
    expect(trailOsmStatus([free(ids[0]!,true,{backing:'OSM'})],[]).status).toBe('OSM');
    expect(trailOsmStatus([free(ids[0]!,true,{backing:'OSM'}),free(ids[1]!)],[]).status).toBe('MIXED');
  });
  it('ignores off-path connectors and reused sections when judging readiness',()=>{
    const offPath:ApproachSection={mode:'FREE',coordinates,path:{...metadata(ids[1]!,false),classification:'OFF_PATH'}};
    expect(trailOsmStatus([free(ids[0]!,true),offPath],[])).toMatchObject({status:'ROCKDEV',ready:true});
  });
});

describe('branching trail geometry',()=>{
  const line=(...points:[number,number][]):ApproachSection=>({mode:'FREE',coordinates:points});
  it('keeps a continuous run as one line and branches as separate lines',()=>{
    expect(trailGeometryFromSections([line([0,0],[0,0.001]),line([0,0.001],[0,0.002])])).toEqual({type:'LineString',coordinates:[[0,0],[0,0.001],[0,0.002]]});
    const branched=trailGeometryFromSections([line([0,0],[0,0.001]),line([0,0.001],[0,0.002]),line([0,0.001],[0.001,0.001])]);
    expect(branched).toEqual({type:'MultiLineString',coordinates:[[[0,0],[0,0.001],[0,0.002]],[[0,0.001],[0.001,0.001]]]});
    expect(Math.round(trailLength(branched))).toBe(Math.round(trailLength({type:'LineString',coordinates:[[0,0],[0,0.002]]})+trailLength({type:'LineString',coordinates:[[0,0.001],[0.001,0.001]]})));
  });
  it('accepts only sections that form one connected group',()=>{
    expect(trailSectionsConnected([line([0,0],[0,0.001]),line([0,0.001],[0.001,0.001]),line([0.001,0.001],[0.002,0.001])])).toBe(true);
    expect(trailSectionsConnected([line([0,0],[0,0.001]),line([1,1],[1,1.001])])).toBe(false);
  });
});

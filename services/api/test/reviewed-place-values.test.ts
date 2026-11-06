import {describe,it,expect} from 'vitest';
import {placeFactValues} from '../src/rockdev/reviewed-facts-service.js';
import {SourceSpatialObservationV1Schema} from '@topomare/rockdev-contracts';

const place={id:'00000000-0000-4000-8000-000000000001',kind:'boulder',parentId:null,name:'Field boulder',revision:2,geometryRevision:3,
  location:{type:'Point',coordinates:[-8,39]},extent:null,positionSource:'FIELD',scannerDerived:false,characteristics:[],related:[],retired:false,
  stage:'DEVELOPMENT_ADVANCED',horizontalUncertaintyMetres:120};
describe('reviewed place measurements',()=>{
  it('retains measured uncertainty and actual development stage in reviewed facts',()=>{
    const facts=placeFactValues(place),observation=SourceSpatialObservationV1Schema.parse(facts.get('spatial_observation'));
    expect(observation).toMatchObject({role:'subject_position',positionalUncertainty:{horizontalMetres:120},unknownReasons:{positionalUncertainty:null}});
    expect(facts.get('development_stage')).toBe('DEVELOPMENT_ADVANCED');
    expect(SourceSpatialObservationV1Schema.parse(placeFactValues({...place,horizontalUncertaintyMetres:null}).get('spatial_observation')).positionalUncertainty).toBeNull();
  });
  it('keeps low cliffs and parking as their actual subject kinds and omits unlocated spatial facts',()=>{
    expect(SourceSpatialObservationV1Schema.parse(placeFactValues({...place,kind:'low_cliff'}).get('spatial_observation')))
      .toMatchObject({subject:{kind:'low_cliff'},role:'subject_position'});
    expect(SourceSpatialObservationV1Schema.parse(placeFactValues({...place,kind:'parking'}).get('spatial_observation')))
      .toMatchObject({subject:{kind:'parking'},role:'parking'});
    expect(placeFactValues({...place,location:null}).has('spatial_observation')).toBe(false);
  });
});

import {readFileSync} from 'node:fs';
import {describe,it,expect} from 'vitest';
import {scoutingContext,type ContextFact} from '../src/rockdev/catalog-scouting-context.js';
const example=JSON.parse(readFileSync(new URL('../../../packages/contracts/src/shared-rockdb/spatial-facts.fixture.json',import.meta.url),'utf8'));
function row():ContextFact{return {sourceSystem:'CLIMBING_INGEST',sourceId:example.wire.payload.sourceId,fact:structuredClone(example.wire.payload.facts[0])};}
describe('catalog geography as scouting context',()=>{
  it('preserves sector location and unlocated boulder presence without fabricating positions or accuracy',()=>{
    const sector=row(),child=row();Object.assign(child.fact,{sourceSubjectId:'boulder:no-gps',subjectKind:'boulder',field:'subject_relation',
      value:{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:sector.fact.sourceSubjectId}});
    const result=scoutingContext([sector,child]);expect(result).toHaveLength(1);
    expect(result[0]).toMatchObject({kind:'BOULDER_AREA',unlocatedBoulderCount:1,qualificationLabel:false,
      location:{role:'area_reference',extent:null,positionalUncertainty:null}});
    expect(result[0]!.location.subject.kind).toBe('sector');
  });
  it('does not promote coordinates with an unknown role into boulder-area evidence',()=>{
    const sector=row(),child=row();(sector.fact.value as {role:string}).role='unknown';
    Object.assign(child.fact,{sourceSubjectId:'boulder:no-gps',subjectKind:'boulder',field:'subject_relation',
      value:{schemaVersion:1,contract:'source.subject-relation.v1',relation:'parent',targetSourceSubjectId:sector.fact.sourceSubjectId}});
    expect(scoutingContext([sector,child])[0]).toMatchObject({kind:'CLIMBING_CONTEXT',unlocatedBoulderCount:1,qualificationLabel:false});
  });
  it('keeps access coordinates separate and excludes scanner ancestry from independent evidence',()=>{
    const parking=row();(parking.fact.value as {role:string}).role='parking';parking.fact.derivation.scannerDerived=true;
    const result=scoutingContext([parking]);expect(result[0]).toMatchObject({kind:'ACCESS_CONTEXT',independentOfScanner:false,qualificationLabel:false});
    parking.fact.operation='retract';expect(scoutingContext([parking])).toEqual([]);
  });
});

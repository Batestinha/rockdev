import {describe,it,expect} from 'vitest';
import {mergeCatalogFields,catalogRecordId,catalogSubject,type CatalogValues} from '../src/rockdev/catalog-import-model.js';
import {SourceSpatialObservationV1Schema,type ReviewedFactRevisionV1} from '@topomare/rockdev-contracts';
const base:CatalogValues={name:'Source boulder',description:'Original',location:null,footprint:null,grade:null};
const fact=(field:string,value:unknown,overrides:Partial<ReviewedFactRevisionV1>={})=>({sourceSubjectId:'b1',subjectKind:'boulder',operation:'upsert',field,value,uncertain:false,visibility:'MEMBERS',derivation:{origin:'SOURCE',scannerDerived:false,inputs:[]},...overrides}) as ReviewedFactRevisionV1;
function spatial(subject:string){return SourceSpatialObservationV1Schema.parse({schemaVersion:1,contract:'source.spatial-observation.v1',subject:{sourceSubjectId:subject,kind:'boulder',parentSourceSubjectId:null},role:'subject_position',
 raw:{basis:'printed_coordinates',coordinateText:'-8.9 38.5',geometryText:null,precisionText:'1m',uncertaintyText:'2m',extentText:null,relativeLocation:null,crs:'EPSG:4326',datum:'WGS84',axisOrder:'longitude_latitude'},
 normalized:{crs:'EPSG:4326',geometry:{type:'Point',coordinates:[-8.9,38.5]}},sourcePrecision:{value:1,unit:'metre',description:null},
 positionalUncertainty:{horizontalMetres:2,confidenceLevel:null,method:'source statement'},extent:null,
 normalization:{recipeVersion:'v1',software:'source',softwareVersion:'1',operation:'identity',grids:[],warnings:[]},
 unknownReasons:{crs:null,datum:null,axisOrder:null,sourcePrecision:null,positionalUncertainty:null,normalization:null,extent:'No measured boundary'}});}
describe('ordinary catalog imports',()=>{
 it('uses precise source-established places without a duplicate development visit',()=>{
  const subject=catalogSubject('source','b1',[{sequence:1,fact:fact('spatial_observation',spatial('b1'))}]);
  expect(subject.evidence).not.toBeNull();
 });
 it('keeps approximate positions for area learning without making object labels',()=>{
  for(const uncertainty of [null,{horizontalMetres:1000,confidenceLevel:null,method:'regional reference'}]){
   const value=spatial('b1');value.positionalUncertainty=uncertainty;value.unknownReasons.positionalUncertainty=uncertainty?null:'Not stated';
   const subject=catalogSubject('source','b1',[{sequence:1,fact:fact('spatial_observation',value)}]);
   expect(subject.evidence).toBeNull();expect(subject.areaEvidence.eligible).toBe(uncertainty!==null);
  }
 });
 it('accepts independent source derivation and rejects prediction-derived coordinates',()=>{
  const value=spatial('b1'),derived={origin:'CATALOG',scannerDerived:false,inputs:[{sourceSystem:'CLIMBING_INGEST',sourceId:'source',observationId:'printed',revisionId:'revision'}]} as ReviewedFactRevisionV1['derivation'];
  expect(catalogSubject('source','b1',[{sequence:2,fact:fact('spatial_observation',value,{derivation:derived})}]).evidence).not.toBeNull();
  expect(catalogSubject('source','b1',[{sequence:2,fact:fact('spatial_observation',value,{derivation:{...derived,scannerDerived:true}})}]).evidence).toBeNull();
 });
 it('updates untouched fields and preserves concurrent local edits',()=>{
  const result=mergeCatalogFields(base,{...base,name:'Local name'},{...base,name:'Source correction',description:'New evidence'});
  expect(result.values).toMatchObject({name:'Local name',description:'New evidence'});
  expect(result.conflicts.map(c=>c.field)).toEqual(['name']);
  expect(mergeCatalogFields(result.baseline,result.values,result.baseline).conflicts).toEqual([]);
 });
 it('does not treat a matching local/source edit as a conflict',()=>{
  expect(mergeCatalogFields(base,{...base,name:'Agreed'},{...base,name:'Agreed'}).conflicts).toEqual([]);
 });
 it('imports incomplete subjects without borrowing a parent coordinate',()=>{
  const subject=catalogSubject('source','b1',[{sequence:1,fact:fact('name','Boulder')}]);
  expect(subject.kind).toBe('BOULDER');expect(subject.values.location).toBeNull();expect(subject.evidence).toBeNull();expect(subject.withdrawn).toBe(false);
 });
 it('keeps metadata-only problems and exact source identities',()=>{
  const source='11111111-1111-4111-8111-111111111111';
  expect(catalogSubject(source,'p1',[{sequence:1,fact:fact('grade','6A',{subjectKind:'problem'})}]).kind).toBe('PROBLEM');
  expect(catalogRecordId(source,'b1')).toBe(catalogRecordId(source,'b1'));
  expect(catalogRecordId(source,'b1')).not.toBe(catalogRecordId(source,'b2'));
 });
 it('withdrawal is loss of evidence, never an absence label',()=>{
  const subject=catalogSubject('source','b1',[{sequence:2,fact:fact('name',null,{operation:'retract'})}]);
  expect(subject.withdrawn).toBe(true);expect(subject.evidence).toBeNull();
 });
 it('sits at its most exact position, not the latest',()=>{
  const at=(x:number,metres:number,sequence:number)=>{const value=spatial('b1') as any;value.normalized.geometry={type:'Point',coordinates:[x,38.5]};
    value.positionalUncertainty={horizontalMetres:metres,confidenceLevel:null,method:'test'};value.unknownReasons.positionalUncertainty=null;return {sequence,fact:fact('spatial_observation',value)};};
  expect(catalogSubject('s','b1',[at(-9.1,10,1),at(-9.2,3000,2)]).values.location?.coordinates[0]).toBe(-9.1);
 });
 it('names a subject from its printed label and keeps places out of the hierarchy',()=>{
  const row=(field:string,value:unknown,subjectKind='boulder')=>({sequence:1,fact:{...fact(field,value),subjectKind}});
  expect(catalogSubject('s','b1',[row('source_label','A') as never]).values.name).toBe('Boulder A');
  expect(catalogSubject('s','b1',[row('name','Bikini') as never,row('source_label','J') as never]).values.name).toBe('Bikini');
  expect(catalogSubject('s','p1',[row('name','Roulote Hot Dogs','place') as never]).kind).toBeUndefined();
  expect(catalogSubject('s','a1',[row('name','Baia','area') as never]).kind).toBe('AREA');
 });
});

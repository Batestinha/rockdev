import {test} from 'node:test';
import assert from 'node:assert/strict';
import {acquire,fetchBounded} from '../acquire-geological-context.mjs';
const response = value => new Response(typeof value==='string'?value:JSON.stringify(value),{status:200});
const rights = '<a href="https://creativecommons.org/licenses/by/4.0/">CC BY 4.0</a>';
const geometry={type:'Polygon',coordinates:[[[-9.1,38.4],[-9,38.4],[-9,38.5],[-9.1,38.5],[-9.1,38.4]]]};
const fetcher = async url => {
  const u = new URL(url);
  if(u.hostname==='sig.lneg.pt') return response(rights);
  if(u.searchParams.get('returnIdsOnly')) return response({objectIds:[2,1]});
  return response({type:'FeatureCollection',features:[1,2].map(id=>({type:'Feature',id,geometry,properties:{
    'db.geUnit.featureName':id===1?'Xistos e grauvaques':'Aluviões e depósitos de praia',
    'db.geUnit.representativeLithology_label':id===1?'schist':'sediment',
    'db.geUnit.id_localId':'same-composite-unit','db.geUnitS.mappingFrame_label':'surface geology'}}))});
};
test('retains all constituent labels, raw terms, source provenance and distinct mapped polygons',async()=>{
 const p=await acquire('CGP1M',[-9.2,38.3,-8.9,38.6],fetcher);
 assert.equal(p.units.length,2);assert.notEqual(p.units[0].unitId,p.units[1].unitId);
 assert.deepEqual(p.units[0].properties.assessment.lithologies.map(r=>r.id).sort(),['greywacke','schist']);
 assert.equal(p.units[0].properties.assessment.composition,'MIXED');
 assert.equal(p.units[1].properties.assessment.contexts.every(c=>c.suitability!=='UNSUITABLE'),true);
 assert.equal(p.metadata.license,'CC-BY-4.0');assert.equal(p.metadata.pageReceipts.length,3);
 assert.equal(p.units[0].properties.assessment.lithologies[0].evidence.sourceSha256,p.sourceSha256);
});
test('empty ArcGIS spatial query is explicit missing feature coverage, not failure or unsuitable material',async()=>{
 const f=async url=>response(new URL(url).hostname==='sig.lneg.pt'?rights:{objectIds:null});
 const p=await acquire('CGP50k',[-9.2,38.3,-8.9,38.6],f);
 assert.equal(p.units.length,0);assert.match(p.metadata.limitations.join(' '),/No vector features/);
});
test('does not activate incomplete pages, accept changed rights or follow arbitrary URLs',async()=>{
 await assert.rejects(acquire('CGP1M',[-9.2,38.3,-8.9,38.6],async url=>{
  const u=new URL(url);if(u.hostname==='sig.lneg.pt')return response(rights);
  return response(u.searchParams.get('returnIdsOnly')?{objectIds:[1,2]}:{type:'FeatureCollection',features:[]});
 }),/Incomplete/);
 await assert.rejects(acquire('CGP1M',[-9.2,38.3,-8.9,38.6],async()=>response('all rights reserved')),/licence/);
 await assert.rejects(fetchBounded('https://example.com/geology'),/reviewed official/);
});

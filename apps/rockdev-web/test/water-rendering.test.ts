import {describe,it,expect} from 'vitest';
import {readFile} from 'node:fs/promises';
import {featureFilter} from '@maplibre/maplibre-gl-style-spec';
import {RockdevMapCatalogV3Schema} from '@topomare/rockdev-contracts';
import {catalogStyle} from '../src/PlaceMap.js';
const data=JSON.parse(await readFile(new URL('./fixtures/water-evora-z9.json',import.meta.url),'utf8'));
const catalog=RockdevMapCatalogV3Schema.parse(JSON.parse(await readFile(new URL('../../../scripts/tests/current-geospatial-fixture.json',import.meta.url),'utf8')).catalog);
describe('mixed Protomaps water geometries',()=>{
  it('draws the real Evora rivers as lines, while preserving water polygons',()=>{
    const vector=catalog.sources.find(s=>s.kind==='VECTOR_PMTILES')!;
    if(vector.kind!=='VECTOR_PMTILES')throw Error('Missing vector fixture');
    vector.vectorSchema='PROTOMAPS';delete vector.sourceLayer;
    const style=catalogStyle(catalog,vector.sourceId,[],false,true);
    const fill=style.layers.find(l=>l.type==='fill'&&l['source-layer']==='water')!;
    const line=style.layers.find(l=>l.type==='line'&&l['source-layer']==='water')!;
    if(!('filter' in fill)||!('filter' in line))throw Error('Missing water filters');
    const filled=data.features.filter((f:any)=>featureFilter(fill.filter).filter({zoom:9},f));
    const stroked=data.features.filter((f:any)=>featureFilter(line.filter).filter({zoom:9},f));
    expect(filled.map((f:any)=>f.type)).toEqual([3,3]);
    expect(stroked.map((f:any)=>f.properties.name).sort()).toEqual(['Ribeira de Odivelas','Rio Almansor','Rio Degebe','Rio Sado','Rio Xarrama']);
  });
});

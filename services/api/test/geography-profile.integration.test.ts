import {readFileSync} from 'node:fs';
import {createHash,randomUUID} from 'node:crypto';
import {describe,it,expect,beforeAll,afterAll,vi} from 'vitest';
import pg from 'pg';
import {GeographyProfileSchema,ReviewedFactRevisionV1Schema,type GeographyProfile} from '@topomare/rockdev-contracts';
import {activateGeographyProfile} from '../src/rockdev/geography-profile.js';
import {CatalogSourceImporter} from '../src/rockdev/catalog-source-importer.js';
import {catalogRecordId} from '../src/rockdev/catalog-import-model.js';
const url=process.env.ROCKDEV_TEST_DATABASE_URL;
const fixture=JSON.parse(readFileSync(new URL('../../../packages/contracts/src/shared-rockdb/spatial-facts.fixture.json',import.meta.url),'utf8')).wire.payload.facts[0];
const profile=GeographyProfileSchema.parse(JSON.parse(readFileSync(new URL('../../../ops/geography/portugal.json',import.meta.url),'utf8')));
describe.skipIf(!url)('configured working coverage and source import',()=>{
 if(!url||new URL(url).hostname!=='127.0.0.1'||new URL(url).port==='5432'||process.env.ROCKDEV_INTEGRATION_ISOLATED!=='1')throw Error('Use an isolated local test database');
 const owner=new pg.Pool({connectionString:url,max:1});
 const pool=new pg.Pool({connectionString:url,max:1,options:'-c role=rockdev_api'}),source=randomUUID();let sequence=0,active:GeographyProfile|undefined;
 const importer=new CatalogSourceImporter(pool,'https://rockdb.example.test/api','fixture-token');
 const fact=(subject:string,field:string,value:unknown,kind='boulder')=>ReviewedFactRevisionV1Schema.parse({...structuredClone(fixture),visibility:'MEMBERS',sourceSubjectId:subject,subjectKind:kind,field,value,observationId:subject+':'+field,revisionId:randomUUID()});
 const position=(subject:string,coordinate:[number,number])=>{const value=structuredClone(fixture.value);value.subject={sourceSubjectId:subject,kind:'boulder',parentSourceSubjectId:null};value.role='subject_position';value.normalized.geometry.coordinates=coordinate;return fact(subject,'spatial_observation',value);};
 async function deliver(facts:ReturnType<typeof fact>[]){
  const items=facts.map(f=>({sequence:++sequence,sourceSystem:'CLIMBING_INGEST',sourceId:source,receivedAt:new Date().toISOString(),observationId:f.observationId,revisionId:f.revisionId,unavailable:false,fact:f}));
  const page={schemaVersion:active?2:1,contract:active?'catalog.spatial-facts.v2':'catalog.spatial-facts.v1',through:sequence,nextAfter:sequence,hasMore:false,items,
    ...(active?{scopeRevision:createHash('sha256').update(JSON.stringify(active.workingArea)).digest('hex'),hydration:[]}:{} )};
  vi.stubGlobal('fetch',vi.fn(async()=>new Response(JSON.stringify(page),{status:200})));
  await importer.receivePage();await importer.materialize();await importer.materialize();
 }
 beforeAll(async()=>{await owner.query("SELECT rockdev.activate_hierarchy_epoch_v2($1,$1,$1,'geography-fixture',$2::uuid) WHERE NOT EXISTS(SELECT 1 FROM rockdev.hierarchy_epoch_cutovers WHERE epoch=2)",['a'.repeat(64),randomUUID()]);sequence=Number((await pool.query('SELECT after_sequence FROM rockdev.catalog_import_state WHERE singleton')).rows[0].after_sequence);});
 afterAll(async()=>{vi.unstubAllGlobals();await pool.end();await owner.end();});
 it('retains legacy records, prevents new overseas imports and permits an independent configured region',async()=>{
  await deliver([fact('legacy','name','Existing overseas record'),position('legacy',[139.7,35.7])]);
  active=profile;await activateGeographyProfile(pool,profile);
  await deliver([fact('lisbon','name','Lisbon'),position('lisbon',[-9.14,38.72]),fact('outside','name','Overseas'),position('outside',[139.7,35.7])]);
  expect((await pool.query('SELECT id FROM rockdev.boulders WHERE id=$1',[catalogRecordId(source,'outside')])).rowCount).toBe(0);
  expect((await pool.query('SELECT id FROM rockdev.boulders WHERE id=$1',[catalogRecordId(source,'lisbon')])).rowCount).toBe(1);
  await pool.query('UPDATE rockdev.boulders SET notes=$2,aggregate_revision=aggregate_revision+1 WHERE id=$1',[catalogRecordId(source,'legacy'),'Preserved local work']);
  await expect(pool.query('UPDATE rockdev.boulders SET location=ST_SetSRID(ST_MakePoint(139.7,35.7),4326),aggregate_revision=aggregate_revision+1,geometry_revision=geometry_revision+1 WHERE id=$1',[catalogRecordId(source,'lisbon')])).rejects.toMatchObject({constraint:'rockdev_working_geography'});
  await expect(activateGeographyProfile(pool,{...profile,title:'Changed without revision'})).rejects.toThrow('immutable');
  const spain=GeographyProfileSchema.parse(JSON.parse(readFileSync(new URL('../../../ops/geography/fixture-spain.json',import.meta.url),'utf8')));active=spain;await activateGeographyProfile(pool,spain);
  await deliver([fact('spain','name','Configured Spain'),position('spain',[-3.5,39.5])]);
  expect((await pool.query('SELECT id FROM rockdev.boulders WHERE id=$1',[catalogRecordId(source,'spain')])).rowCount).toBe(1);
 });
});

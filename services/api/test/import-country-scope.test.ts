import {readFileSync} from 'node:fs';
import {afterEach,describe,expect,it,vi} from 'vitest';
import {GeographyProfileSchema} from '@topomare/rockdev-contracts';
import * as geography from '../src/rockdev/geography-profile.js';
import {allowedImportCountryKeys,importCountryAllowed} from '../src/rockdev/import-country-scope.js';
import {DiscoveryMapIndex,locateMapAreas} from '../src/rockdev/discovery-map-index.js';
import {DiscoveryService} from '../src/rockdev/discovery-service.js';
import {importCandidateSnapshot} from '../src/rockdev/candidate-import-service.js';
import type {DatabasePool} from '../src/database.js';

const profile=GeographyProfileSchema.parse(JSON.parse(readFileSync(new URL('../../../ops/geography/portugal.json',import.meta.url),'utf8')));
const portuguese:[number,number]=[-9.39,38.79],spanish:[number,number]=[-8.15786292,41.966685];
const scope=(countries=['PT'])=>vi.spyOn(geography,'geographyProfile').mockReturnValue({...profile,imports:{...profile.imports!,countryCodes:countries}});
afterEach(()=>vi.restoreAllMocks());
const row=(n:number,point:[number,number],pipeline='OSM_FEATURES')=>({id:`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`,
  object_id:`10000000-0000-4000-8000-${String(n).padStart(12,'0')}`,kind:'BOULDER',pipeline,x:point[0],y:point[1],score:.8,excluded:false,
  location:{type:'Point',coordinates:point},footprint:null,presence:'PRESENT',modalities:['EXTERNAL'],geological_decision:'NO_VETO',payload:{pipeline}});
function fixture(rows:ReturnType<typeof row>[]){
  const query=vi.fn(async(sql:string)=>{
    if(sql.includes('discovery_current_scanner_revision'))return {rows:[{revision:null}]};
    if(sql.includes('SELECT key,label FROM rockdev.candidate_pipelines'))return {rows:[{key:'OSM_FEATURES',label:'OpenStreetMap'}]};
    if(sql.includes('discovery_effective_candidate_read')||sql.includes('FROM rockdev.discovery_candidates'))return {rows};
    return {rows:[]};
  });
  const client={query,release:vi.fn()},pool={query,connect:async()=>client} as unknown as DatabasePool;
  return {pool,query};
}
describe('configured import countries, including features spilling over a regional extract boundary',()=>{
  it('uses actual coordinates, includes Portuguese islands/coast, and allows explicit multi-country imports',async()=>{
    const points=new Map<string,[number,number]>([['sintra',portuguese],['galicia',spanish],['madeira',[-16.9,32.65]],['azores',[-25.67,37.74]],['coast',[-9.5005,38.7804]]]);
    expect([...(await allowedImportCountryKeys('OSM_FEATURES',points,['PT']))!]).toEqual(['sintra','madeira','azores','coast']);
    expect((await allowedImportCountryKeys('OSM_FEATURES',points,['PT','ES']))?.has('galicia')).toBe(true);
    expect(await allowedImportCountryKeys('CUSTOM_WORLD',points,['PT'])).toBeUndefined();
    expect(await allowedImportCountryKeys('OSM_FEATURES',points,[])).toBeUndefined();
    expect(importCountryAllowed('OSM_FEATURES',null,['PT'])).toBe(false);
  });
  it('keeps far totals, cells, bounded detail hydration and legacy map pages on the same country scope',async()=>{
    scope();const {pool}=fixture([row(1,portuguese),row(2,spanish)]),index=new DiscoveryMapIndex(pool,locateMapAreas,()=>100,async()=>{});
    const view={west:-10,south:38,east:-6,north:43,zoom:5};
    const first=await index.summary(view);
    expect(first.total).toBe(1);expect(first.areas.some(a=>a.country==='country:ES')).toBe(false);
    await vi.waitFor(async()=>expect((await index.summary(view)).exact).toBe(true));
    const final=await index.summary(view);expect(final.total).toBe(1);expect(final.cells?.reduce((n,c)=>n+c.count,0)).toBe(1);
    const service=new DiscoveryService(pool);
    const {zoom,...bounds}=view;
    expect((await service.map(bounds)).candidates.map(m=>m.candidateId)).toEqual([row(1,portuguese).id]);
    expect((await service.mapObjects([row(1,portuguese).object_id,row(2,spanish).object_id],false,false)).map(m=>m.candidateId)).toEqual([row(1,portuguese).id]);
  });
  it('preserves independent non-import evidence and honours a newly allowed country without relabelling coordinates',async()=>{
    const settings=scope();const {pool}=fixture([row(1,portuguese),row(2,spanish),row(3,spanish,'CUSTOM_WORLD')]);
    const index=new DiscoveryMapIndex(pool,locateMapAreas,()=>100,async()=>{}),view={west:-10,south:38,east:-6,north:43,zoom:5};
    expect((await index.summary(view)).total).toBe(2);
    settings.mockReturnValue({...profile,imports:{...profile.imports!,countryCodes:['PT','ES']}});
    expect((await index.summary(view)).total).toBe(3);
  });
  it('keeps merged OSM and espeleoPT evidence within the same country scope after refinement',async()=>{
    scope();const mixed={...row(2,spanish),payload:{pipeline:'OSM_FEATURES',importPipelines:['OSM_FEATURES','ESPELEO_PT']}};
    const {pool}=fixture([row(1,portuguese),mixed]),index=new DiscoveryMapIndex(pool,locateMapAreas,()=>100,async()=>{});
    const view={west:-10,south:38,east:-6,north:43,zoom:5};
    expect((await index.summary(view)).total).toBe(1);
    await vi.waitFor(async()=>expect((await index.summary(view)).exact).toBe(true));
    expect((await index.summary(view)).areas.every(a=>a.country==='country:PT')).toBe(true);
    expect(await new DiscoveryService(pool).mapObjects([row(1,portuguese).object_id,mixed.object_id],false,false)).toHaveLength(1);
    expect(await allowedImportCountryKeys('ESPELEO_PT',new Map([['es',spanish]]),['PT'])).toEqual(new Set());
  });
  it('reports an out-of-country staging record without writing its geometry or deleting existing provenance',async()=>{
    scope();const query=vi.fn(async(sql:string)=>{
      if(sql.includes('SELECT default_score'))return {rows:[{default_score:.35,label:'OSM',attribution:'OSM'}]};
      if(sql.includes('count(*)::int candidates'))return {rows:[{candidates:0,excluded:0}]};
      return {rows:[]};
    });
    const pool={connect:async()=>({query,release:vi.fn()})} as unknown as DatabasePool;
    const result=await importCandidateSnapshot(pool,{contract:'topomare.rockdev.candidate-import.v1',pipeline:'OSM_FEATURES',sourceSha256:'c'.repeat(64),
      sourceUrl:'https://example.test/portugal.osm.pbf',fetchedAt:'2026-11-13T00:00:00.000Z',recordCount:1},
    [{scope:'DIRECT',recordKey:'node/1',location:{type:'Point',coordinates:spanish},footprint:null,uncertaintyMetres:10,label:'Rock',recordUrl:null,scoreAdjustment:0,details:{}}],null,{stageOnly:true});
    expect(result).toMatchObject({candidates:0,skipped:1,skippedRecords:['node/1']});
    expect(query.mock.calls.some(([sql])=>sql.includes('ST_GeomFromGeoJSON')||sql.includes('DELETE'))).toBe(false);
  });
});

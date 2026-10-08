import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import type {PoolClient} from 'pg';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {resolvePrioritySelection} from '../src/rockdev/discovery-selection-service.js';
import {commandScanningSelection,configureScanningSource,requestScanningSourceRefresh,completeScanningSourceRefresh,
  scanningSelectionCells} from '../src/rockdev/scanning-selection-service.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const polygon=async(c:PoolClient,b:number[])=>(await c.query(
  'SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g',b)).rows[0].g;
const identities=(cells:{x:number;y:number}[])=>cells.map(c=>`${c.x}:${c.y}`);
describe.skipIf(!file)('indexed mainland selection geometry',()=>{
  it('resolves and saves uncapped selections on a detailed mainland within the existing deadline',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),boundary=randomUUID();
      await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries
        (id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_Transform(ST_Buffer(ST_SetSRID(ST_Point(0,0),3763),20000,'quad_segs=40000'),4326)),
          repeat('a',64),repeat('a',64),$2,clock_timestamp())`,[boundary,actor]);
      expect((await c.query('SELECT count(*)::int n FROM rockdev.scanning_mainland_fragments WHERE boundary_id=$1',[boundary])).rows[0].n).toBeGreaterThan(100);
      const geometry=await polygon(c,[1,1,8191,8191]);
      await c.query('SET LOCAL ROLE rockdev_api');
      await c.query('SET LOCAL statement_timeout=2000');
      const resolved=await resolvePrioritySelection(pool,{geometry});
      expect(resolved.count).toBe(256);expect(resolved.limit).toBeNull();expect(resolved.oversized).toBe(false);
      const selectionId=randomUUID();
      let saved=await commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId,
        name:'Detailed mainland',kind:'FRESH',filters:{geology:true,settlements:true},pauseAfterCompletion:false});
      saved=await commandScanningSelection(pool,actor,{action:'ADD_CELLS',requestId:randomUUID(),selectionId,
        expectedRevision:saved.selection.revision,cells:resolved.cells.map(({x,y})=>({x,y}))});
      expect(saved.selection.cellCount).toBe(256);
      saved=await commandScanningSelection(pool,actor,{action:'ADD_GEOMETRY',requestId:randomUUID(),selectionId,
        expectedRevision:saved.selection.revision,geometry});expect(saved.selection.cellCount).toBe(256);
    });
  },60000);

  it('preserves holes, offshore exclusion, points, fragment seams and overlapping source features',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID(),boundary=randomUUID();
      await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries
        (id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_Transform(ST_Difference(ST_MakeEnvelope(0,0,4096,4096,3763),
          ST_MakeEnvelope(500,500,1548,1548,3763)),4326)),repeat('b',64),repeat('b',64),$2,clock_timestamp())`,[boundary,actor]);
      const geometry=await polygon(c,[10,10,4086,4086]);
      const expected=(await c.query(`SELECT grid.i x,grid.j y FROM rockdev.dgt_reviewed_mainland_boundaries b
        CROSS JOIN LATERAL ST_SquareGrid(512,ST_MakeEnvelope(10,10,4086,4086,3763)) grid
        WHERE b.id=$1 AND ST_Relate(grid.geom,ST_Transform(b.boundary,3763),'T********') ORDER BY grid.i,grid.j`,[boundary])).rows;
      await c.query('SET LOCAL ROLE rockdev_api');
      const resolved=await resolvePrioritySelection(pool,{geometry});expect(identities(resolved.cells)).toEqual(identities(expected));
      expect(identities(resolved.cells)).not.toContain('1:1');
      const point=async(x:number,y:number)=>(await c.query(
        'SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point($1,$2),3763),4326))::jsonb g',[x,y])).rows[0].g.coordinates;
      expect((await resolvePrioritySelection(pool,{point:await point(750,750)})).count).toBe(0);
      expect((await resolvePrioritySelection(pool,{point:await point(-500,-500)})).count).toBe(0);
      expect((await resolvePrioritySelection(pool,{point:await point(2304,2304)})).count).toBe(1);
      expect((await resolvePrioritySelection(pool,{geometry:await polygon(c,[600,600,900,900])})).count).toBe(0);
      const sourceId=randomUUID(),snapshotId=randomUUID(),selectionId=randomUUID();
      await configureScanningSource(pool,actor,{requestId:randomUUID(),expectedRevision:0,id:sourceId,key:'fixture.unconfigured-area',
        label:'Arbitrary source',adapter:{key:'geojson-file',kind:'STRUCTURED_FILE',config:{}},refreshDays:30,enabled:true});
      await requestScanningSourceRefresh(pool,actor,{requestId:snapshotId,sourceId,expectedRevision:1,reason:'ON_DEMAND'});
      await completeScanningSourceRefresh(pool,actor,{requestId:randomUUID(),snapshotId,sourceVersion:'fixture',acquiredAt:new Date().toISOString(),sha256:'c'.repeat(64),
        acquisition:{kind:'FILE',name:'areas.geojson',byteSize:100,sha256:'c'.repeat(64)},
        features:['a','b'].map(id=>({id,name:id,geometry,properties:{}}))});
      let saved=await commandScanningSelection(pool,actor,{action:'CREATE',requestId:randomUUID(),selectionId,
        name:'Overlapping source',kind:'FRESH',filters:{geology:true,settlements:true},pauseAfterCompletion:false});
      saved=await commandScanningSelection(pool,actor,{action:'ADD_SOURCE',requestId:randomUUID(),selectionId,
        expectedRevision:saved.selection.revision,snapshotId,featureIds:['a','b']});
      expect(saved.selection.cellCount).toBe(resolved.count);
      expect(identities((await scanningSelectionCells(c,{selectionId,limit:1000})).items)).toEqual(identities(resolved.cells));
    });
  },60000);
});

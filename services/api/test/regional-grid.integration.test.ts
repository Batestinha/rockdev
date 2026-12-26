import {randomUUID} from 'node:crypto';
import {describe,it,expect} from 'vitest';
import type {PoolClient} from 'pg';
import type {GeographyClient} from '@topomare/geography-client';
import {runtimeDatabaseFixture as discoveryDatabaseFixture} from './discovery-database-fixture.js';
import {resolvePrioritySelection} from '../src/rockdev/discovery-selection-service.js';
import {bindScannerGrid,forgetScannerGrid,gridSql,readScannerGrid,SCANNER_INTEGRATION} from '../src/rockdev/regional-grid.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
const region=(grid:Record<string,unknown>,revision='portugal-v1',scanner:unknown={contract:'rockdev.national-scanning.v1',acquisitionCellMetres:8000,territory:'MAINLAND',surveyName:'mainland Portugal'})=>({
  id:'portugal',revision,grid:{originX:0,originY:0,overlapMetres:32,...grid},
  providers:[{key:'dgt-lidar',integration:SCANNER_INTEGRATION,kind:'POINT_CLOUD',configuration:{nativeCrs:'EPSG:3763',scanner}},{key:'osm-features',integration:'rockdev.osm-features',kind:'FEATURES',configuration:{}}]});
const catalogue=(...regions:unknown[])=>({call:async(operation:string)=>{expect(operation).toBe('catalogue.regions');return {regions};}}) as unknown as GeographyClient;
const land=async(c:PoolClient,actor:string)=>{
  const id=randomUUID();
  await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries(id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
    VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,4096,4096,3763),4326)),repeat('c',64),repeat('c',64),$2,clock_timestamp())`,[id,actor]);
  return id;
};
const square=async(c:PoolClient,bounds:number[])=>(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_MakeEnvelope($1,$2,$3,$4,3763),4326))::jsonb g',bounds)).rows[0].g;

describe('scanner grid SQL',()=>{
  it('writes every cell expression from the grid it is given',()=>{
    const sql=gridSql({regionId:'x',revision:null,crs:'EPSG:25830',srid:25830,cell:500,acquisitionCell:8000,territory:'T',surveyName:'x'});
    expect(sql.envelope('c.x','c.y')).toBe('ST_MakeEnvelope(c.x*500,c.y*500,(c.x+1)*500,(c.y+1)*500,25830)');
    expect(sql.envelope('x','y',250)).toBe('ST_MakeEnvelope(x*500-250,y*500-250,(x+1)*500+250,(y+1)*500+250,25830)');
    expect(sql.id('x','y')).toBe("concat('500:',x,':',y)");expect(sql.native('g')).toBe('ST_Transform(g,25830)');expect(sql.half).toBe(250);
    expect(sql.box({x:-2,y:3})).toEqual([-1000,1500,-500,2000]);
    expect(()=>gridSql({regionId:'x',revision:null,crs:'EPSG:1',srid:1.5,cell:500,acquisitionCell:8000,territory:'T',surveyName:'x'})).toThrow();
  });
});
describe.skipIf(!file)('regional scanner grid',()=>{
  it('has no grid of its own: without a binding the selection asks for a regional configuration',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      await c.query('DELETE FROM rockdev.regional_scanner_bindings');forgetScannerGrid();
      expect(await readScannerGrid(pool)).toBeNull();
      await expect(resolvePrioritySelection(pool,{geometry:await square(c,[1,1,2047,2047])})).rejects.toMatchObject({code:'region_not_configured'});
      // No region names the scanner, or its settings are missing: nothing is bound.
      expect(await bindScannerGrid(pool,catalogue())).toMatchObject({state:'NONE'});
      expect(await bindScannerGrid(pool,catalogue(region({crs:'EPSG:3763',cellSizeMetres:512},'portugal-v1',null)))).toMatchObject({state:'NONE'});
      expect(await bindScannerGrid(pool,catalogue(region({crs:'EPSG:3763',cellSizeMetres:512}),{...region({crs:'EPSG:3763',cellSizeMetres:512}),id:'other'}))).toMatchObject({state:'NONE'});
      expect(await readScannerGrid(pool)).toBeNull();
    });forgetScannerGrid();
  },60000);

  it('keeps the grid of the DGT integration where it is in use, then follows the regional configuration',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID();
      await c.query('DELETE FROM rockdev.regional_scanner_bindings');forgetScannerGrid();
      await land(c,actor);forgetScannerGrid();
      expect(await readScannerGrid(pool)).toMatchObject({regionId:'portugal',revision:null,crs:'EPSG:3763',srid:3763,cell:512,acquisitionCell:8000,territory:'MAINLAND'});
      const geometry=await square(c,[1,1,2047,2047]);
      const before=await resolvePrioritySelection(pool,{geometry});
      expect(before.count).toBe(16);expect(before.cells[0]).toMatchObject({x:0,y:0,id:'512:0:0'});
      // The regional configuration that names this scanner records itself against the same grid.
      expect(await bindScannerGrid(pool,catalogue(region({crs:'EPSG:3763',cellSizeMetres:512})))).toEqual({state:'BOUND'});
      expect(await bindScannerGrid(pool,catalogue(region({crs:'EPSG:3763',cellSizeMetres:512})))).toEqual({state:'UNCHANGED'});
      expect(await readScannerGrid(pool)).toMatchObject({revision:'portugal-v1',cell:512});
      expect((await c.query("SELECT origin FROM rockdev.regional_scanner_bindings")).rows[0].origin).toBe('REGIONAL_CONFIGURATION');
      expect((await c.query("SELECT count(*)::int n FROM rockdev.audit_events WHERE action='rockdev.scanner_grid.bound'")).rows[0].n).toBe(1);
      expect((await resolvePrioritySelection(pool,{geometry})).cells).toEqual(before.cells);
      // With no scanned cells yet, a new revision may change the cell size, and every selection follows it.
      expect(await bindScannerGrid(pool,catalogue(region({crs:'EPSG:3763',cellSizeMetres:256},'portugal-v2')))).toEqual({state:'BOUND'});
      const finer=await resolvePrioritySelection(pool,{geometry});
      expect(finer.count).toBe(64);expect(finer.cells[0]).toMatchObject({id:'256:0:0'});
      const side=(await c.query('SELECT ST_Perimeter(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON($1),4326),3763))/4 m',[JSON.stringify(finer.cells[0]!.geometry)])).rows[0].m;
      expect(side).toBeCloseTo(256,3);
      const point=(await c.query('SELECT ST_AsGeoJSON(ST_Transform(ST_SetSRID(ST_Point(300,300),3763),4326))::jsonb g')).rows[0].g.coordinates;
      expect((await resolvePrioritySelection(pool,{point})).cells.map(cell=>cell.id)).toEqual(['256:1:1']);
      // A region that works in another coordinate system cannot use this scanner, whose tables are typed for one.
      expect(await bindScannerGrid(pool,catalogue(region({crs:'EPSG:25830',cellSizeMetres:500},'spain-v1')))).toMatchObject({state:'NONE',detail:expect.stringContaining('EPSG:3763')});
      expect(await bindScannerGrid(pool,catalogue(region({crs:'REGION:fixture-zone-55',cellSizeMetres:400},'austral-v1')))).toMatchObject({state:'NONE'});
      expect(await bindScannerGrid(pool,catalogue(region({crs:'EPSG:3763',cellSizeMetres:512,originX:100},'portugal-v3')))).toMatchObject({state:'NONE'});
      expect(await readScannerGrid(pool)).toMatchObject({revision:'portugal-v2',cell:256});
    });forgetScannerGrid();
  },60000);

  it('never reinterprets scanned cells on another grid',async()=>{
    await discoveryDatabaseFixture(file!,async(c,pool)=>{
      const actor=randomUUID();
      await c.query('DELETE FROM rockdev.regional_scanner_bindings');forgetScannerGrid();
      const boundary=await land(c,actor),plan=randomUUID();
      await c.query("INSERT INTO rockdev.national_acquisition_plans(id,boundary_id,actor_user_id,request_sha256,configuration) VALUES($1,$2,$3,repeat('d',64),'{}')",[plan,boundary,actor]);
      await c.query('INSERT INTO rockdev.national_acquisition_cells(id,plan_id,cell_x,cell_y) VALUES($1,$2,0,0)',[randomUUID(),plan]);
      expect(await bindScannerGrid(pool,catalogue(region({crs:'EPSG:3763',cellSizeMetres:256},'portugal-v2')))).toMatchObject({state:'KEPT',detail:expect.stringContaining('512 m')});
      expect(await bindScannerGrid(pool,catalogue(region({crs:'EPSG:3763',cellSizeMetres:512},'portugal-v2',{acquisitionCellMetres:4096,territory:'MAINLAND',surveyName:'mainland Portugal'})))).toMatchObject({state:'KEPT'});
      forgetScannerGrid();expect(await readScannerGrid(pool)).toMatchObject({cell:512,acquisitionCell:8000,revision:null});
      // The database refuses the same change made directly, and refuses to forget the grid.
      await c.query('SAVEPOINT direct');
      await expect(c.query('UPDATE rockdev.regional_scanner_bindings SET cell_size_metres=256')).rejects.toThrow(/cannot change while scanned cells exist/u);
      await c.query('ROLLBACK TO SAVEPOINT direct');
      await expect(c.query('DELETE FROM rockdev.regional_scanner_bindings')).rejects.toThrow(/cannot change while scanned cells exist/u);
      await c.query('ROLLBACK TO SAVEPOINT direct');
      // The same grid under a new revision is recorded: nothing about the cells changes.
      expect(await bindScannerGrid(pool,catalogue(region({crs:'EPSG:3763',cellSizeMetres:512},'portugal-v2')))).toEqual({state:'BOUND'});
      expect(await readScannerGrid(pool)).toMatchObject({cell:512,revision:'portugal-v2'});
    });forgetScannerGrid();
  },60000);
});

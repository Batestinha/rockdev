import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;

describe.skipIf(!file)('scanning resolution with invalid policy masks',()=>{
  it('repairs a self intersecting exclusion polygon before resolving a cell',async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const boundary=randomUUID(),actor=randomUUID(),boundarySha='a'.repeat(64);
      await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries
        (id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,512,512,3763),4326)),$2,$2,$3,clock_timestamp())`,
        [boundary,boundarySha,actor]);
      const geometry=(await c.query<{geometry:unknown;valid:boolean}>(`SELECT
        ST_AsGeoJSON(ST_Transform(ST_GeomFromText(
          'POLYGON((100 100,400 400,100 400,400 100,100 100))',3763),4326),9)::jsonb geometry,
        ST_IsValid(ST_GeomFromText('POLYGON((100 100,400 400,100 400,400 100,100 100))',3763),0) valid`)).rows[0]!;
      expect(geometry.valid).toBe(false);
      const inputs={acquisitionPlanId:randomUUID(),mainlandBoundaryId:boundary,requiredModalities:[],sourceManifestSha256s:[]};
      const mask={geometry:geometry.geometry,fullyExcluded:false,sha256:'fixture-invalid-mask'};
      const result=(await c.query<{detail:{state:string;reason:string;maskSha256:string}}>(
        'SELECT rockdev.scanning_cell_resolution(0,0,$1::jsonb,$2::jsonb) detail',
        [JSON.stringify(inputs),JSON.stringify(mask)])).rows[0]!.detail;
      expect(result).toMatchObject({state:'PENDING',reason:'REQUIRED_INPUT_UNRESOLVED',maskSha256:mask.sha256});
    });
  });

  it('requires only sources that overlap the frozen mainland part of a coastal cell',async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const boundary=randomUUID(),actor=randomUUID(),boundarySha='b'.repeat(64);
      const inside='c'.repeat(64),outside='d'.repeat(64);
      await c.query(`INSERT INTO rockdev.dgt_reviewed_mainland_boundaries
        (id,mutation_id,boundary,source_sha256,request_sha256,reviewed_by,reviewed_at)
        VALUES($1,$1,ST_Multi(ST_Transform(ST_MakeEnvelope(0,0,100,512,3763),4326)),$2,$2,$3,clock_timestamp())`,
        [boundary,boundarySha,actor]);
      await c.query(`INSERT INTO rockdev.discovery_sources
        (manifest_sha256,source_id,source_version,modality,territory,manifest,geography)
        VALUES
          ($1,'inside-mainland','v1','LIDAR','MAINLAND','{}',ST_Transform(ST_MakeEnvelope(0,0,100,512,3763),4326)),
          ($2,'outside-mainland','v1','LIDAR','MAINLAND','{}',ST_Transform(ST_MakeEnvelope(200,0,512,512,3763),4326))`,
        [inside,outside]);
      const inputs={acquisitionPlanId:randomUUID(),mainlandBoundaryId:boundary,requiredModalities:['LIDAR'],
        sourceManifestSha256s:[inside,outside]};
      const mask={fullyExcluded:false,sha256:'fixture-mainland-clip'};

      const result=(await c.query<{detail:{state:string;reason:string;requiredScans:number}}>(
        'SELECT rockdev.scanning_cell_resolution(0,0,$1::jsonb,$2::jsonb) detail',
        [JSON.stringify(inputs),JSON.stringify(mask)])).rows[0]!.detail;

      expect(result).toMatchObject({state:'PENDING',reason:'REQUIRED_SCAN_PENDING',requiredScans:1});
    });
  });
});

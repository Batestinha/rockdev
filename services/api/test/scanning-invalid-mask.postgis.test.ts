import {randomUUID} from 'node:crypto';
import {describe,expect,it} from 'vitest';
import {discoveryDatabaseFixture} from './discovery-database-fixture.js';

const file=process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;

describe.skipIf(!file)('scanning resolution with invalid policy masks',()=>{
  it('repairs a self intersecting exclusion polygon before resolving a cell',async()=>{
    await discoveryDatabaseFixture(file!,async c=>{
      const geometry=(await c.query<{geometry:unknown;valid:boolean}>(`SELECT
        ST_AsGeoJSON(ST_Transform(ST_GeomFromText(
          'POLYGON((100 100,400 400,100 400,400 100,100 100))',3763),4326),9)::jsonb geometry,
        ST_IsValid(ST_GeomFromText('POLYGON((100 100,400 400,100 400,400 100,100 100))',3763),0) valid`)).rows[0]!;
      expect(geometry.valid).toBe(false);
      const inputs={acquisitionPlanId:randomUUID(),requiredModalities:[],sourceManifestSha256s:[]};
      const mask={geometry:geometry.geometry,fullyExcluded:false,sha256:'fixture-invalid-mask'};
      const result=(await c.query<{detail:{state:string;reason:string;maskSha256:string}}>(
        'SELECT rockdev.scanning_cell_resolution(0,0,$1::jsonb,$2::jsonb) detail',
        [JSON.stringify(inputs),JSON.stringify(mask)])).rows[0]!.detail;
      expect(result).toMatchObject({state:'PENDING',reason:'SOURCE_REGISTRATION_PENDING',maskSha256:mask.sha256});
    });
  });
});

import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';
const file=process.env.ROCKDEV_PRIVILEGE_TEST_DATABASE_URL_FILE;
test('operator can read finalized native intake status without reading field payloads',{skip:!file},async()=>{
  const url=new URL((await readFile(file,'utf8')).trim());assert.equal(url.hostname,'127.0.0.1');assert.equal(url.port,'55437');
  const c=new pg.Client({connectionString:url.toString()});await c.connect();
  const query=`SELECT p.manifest_sha256,p.native_version FROM rockdev.field_template_publications p
    JOIN rockdev.mergin_projects project ON project.id=p.project_id WHERE p.project_id='rockdev-field-v3' AND project.enabled
      AND EXISTS(SELECT 1 FROM rockdev.intake_batches b WHERE b.project_id=p.project_id AND b.project_version=p.native_version
        AND b.field_schema_version='rockdev-field-v3' AND b.finalized_at IS NOT NULL AND b.quarantined_count=0)`;
  try {
    await c.query('BEGIN');const ledger=(await c.query('SELECT version,sha256 FROM rockdev.schema_migrations ORDER BY version')).rows;
    await c.query('SAVEPOINT before_grant');await c.query('SET LOCAL ROLE rockdev_operator');
    await assert.rejects(c.query(query),/permission denied for table intake_batches/);await c.query('ROLLBACK TO SAVEPOINT before_grant');
    await c.query(await readFile(new URL('../db/migrations/081_national_field_intake_readiness.sql',import.meta.url),'utf8'));
    await c.query('SET LOCAL ROLE rockdev_operator');await c.query(query);
    for(const column of ['payload','mergin_author','source_geopackage_sha256']){
      await c.query('SAVEPOINT private_payload');await assert.rejects(c.query(`SELECT ${column} FROM rockdev.intake_batches LIMIT 1`),/permission denied/);
      await c.query('ROLLBACK TO SAVEPOINT private_payload');
    }
    await c.query('RESET ROLE');assert.deepEqual((await c.query('SELECT version,sha256 FROM rockdev.schema_migrations ORDER BY version')).rows,ledger);
  }finally{await c.query('ROLLBACK').catch(()=>{});await c.end();}
});

import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import test from 'node:test';
import pg from 'pg';
import {assertDrawpileWorkerDatabaseContract} from '../services/api/src/rockdev/drawpile-worker-database-contract.ts';

const credentialFile=process.env.ROCKDEV_PRIVILEGE_TEST_DATABASE_URL_FILE;
test('national migration removes unintended worker grants while preserving trigger enforcement',
  {skip:!credentialFile},async()=>{
    const url=(await readFile(credentialFile,'utf8')).trim();
    assert.equal(new URL(url).hostname,'127.0.0.1','this test requires an isolated local database');
    const client=new pg.Client({connectionString:url});await client.connect();
    const roles=['rockdev_media_retention_worker','rockdev_mergin_attachment_worker','rockdev_drawpile_worker'];
    const checks=[()=>client.query('SELECT rockdev.assert_media_retention_worker_access()'),
      ()=>client.query('SELECT rockdev.assert_mergin_attachment_worker_access()'),
      ()=>assertDrawpileWorkerDatabaseContract({query:(...args)=>client.query(...args)})];
    try {
      await client.query('BEGIN');
      const ledger=(await client.query('SELECT version,sha256 FROM rockdev.schema_migrations ORDER BY version')).rows;
      assert.equal(ledger.at(-1).version,'078_national_candidate_place_crs.sql');
      await client.query('REVOKE CONNECT,CREATE,TEMPORARY ON DATABASE rockdev FROM PUBLIC');
      for(const role of roles){
        await client.query(`ALTER ROLE ${role} LOGIN NOINHERIT NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS CONNECTION LIMIT 4 VALID UNTIL 'infinity'`);
        await client.query(`ALTER ROLE ${role} RESET ALL`);
        await client.query(`GRANT CONNECT ON DATABASE rockdev TO ${role}`);
        await client.query(`REVOKE CREATE,TEMPORARY ON DATABASE rockdev FROM ${role}`);
      }
      for(let i=0;i<roles.length;i++){
        await client.query('SAVEPOINT before_check');
        await client.query(`SET SESSION AUTHORIZATION ${roles[i]}`);
        await assert.rejects(checks[i]);
        await client.query('ROLLBACK TO SAVEPOINT before_check');
        await client.query('RESET SESSION AUTHORIZATION');
      }
      await client.query(await readFile(new URL('../db/migrations/079_national_trigger_privileges.sql',import.meta.url),'utf8'));
      for(let i=0;i<roles.length;i++){
        await client.query(`SET SESSION AUTHORIZATION ${roles[i]}`);
        await checks[i]();
        await client.query('RESET SESSION AUTHORIZATION');
      }
      assert.deepEqual((await client.query('SELECT version,sha256 FROM rockdev.schema_migrations ORDER BY version')).rows,ledger);
      const publicFunctions=await client.query(`SELECT p.proname FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
        WHERE n.nspname='rockdev' AND EXISTS(SELECT 1 FROM aclexplode(coalesce(p.proacl,acldefault('f',p.proowner))) a
          WHERE a.grantee=0 AND a.privilege_type='EXECUTE')`);
      assert.equal(publicFunctions.rowCount,0);
      await client.query('CREATE TABLE rockdev.national_trigger_privilege_test(id integer)');
      await client.query('INSERT INTO rockdev.national_trigger_privilege_test VALUES(1)');
      await client.query('CREATE TRIGGER retained BEFORE DELETE ON rockdev.national_trigger_privilege_test FOR EACH ROW EXECUTE FUNCTION rockdev.retain_national_map_pack_evidence()');
      await client.query('GRANT DELETE ON rockdev.national_trigger_privilege_test TO rockdev_api');
      await client.query('SAVEPOINT trigger_check');
      await client.query('SET SESSION AUTHORIZATION rockdev_api');
      await assert.rejects(client.query('DELETE FROM rockdev.national_trigger_privilege_test'),/national map-pack evidence is immutable/);
      await client.query('ROLLBACK TO SAVEPOINT trigger_check');
      await client.query('RESET SESSION AUTHORIZATION');
    } finally {
      await client.query('ROLLBACK').catch(()=>{});
      await client.query('RESET SESSION AUTHORIZATION').catch(()=>{});
      await client.end();
    }
  });

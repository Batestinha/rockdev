import {test} from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {discoverIntegrationFixtures,discoverUnitFixtures,selectIntegrationFixtures,verifyIntegrationReport,isolatedDatabaseUrl} from '../lib/backend-integration.mjs';

test('discovers worker, API, PostGIS and JavaScript fixtures, excluding generated copies',async()=>{
  const root=await mkdtemp(join(tmpdir(),'rockdev-discovery-test-'));
  try {
    const expected=['scripts/test/d.integration.test.ts','services/api/test/a.integration.test.mjs','services/api/test/b.postgis.test.ts','services/worker/src/c.integration.test.ts'];
    for(const path of [...expected,'services/api/dist/d.integration.test.js','services/api/node_modules/e.integration.test.ts',
      'services/api/test/unit.test.ts','packages/library/src/unregistered.test.ts']) {
      await mkdir(join(root,path,'..'),{recursive:true});await writeFile(join(root,path),'');
    }
    assert.deepEqual(await discoverIntegrationFixtures(root),expected);
    assert.deepEqual(await discoverUnitFixtures(root),['packages/library/src/unregistered.test.ts','services/api/test/unit.test.ts']);
  } finally {await rm(root,{recursive:true,force:true});}
});
test('filters cannot silently select nothing, ambiguous names or a partial release gate',()=>{
  const files=['a/same.ts','b/same.ts','c/other.ts'];
  assert.deepEqual(selectIntegrationFixtures(files,'other.ts'),['c/other.ts']);
  for(const filter of ['typo','same.ts','other.ts,']) assert.throws(()=>selectIntegrationFixtures(files,filter));
  assert.throws(()=>selectIntegrationFixtures(files,'other.ts',true));
});
const passed={success:true,numTotalTests:1,numPassedTests:1,numFailedTests:0,numPendingTests:0,numTodoTests:0,
  testResults:[{status:'passed',assertionResults:[{status:'passed'}]}]};
test('qualification fails on skipped, todo, empty, crashed or inconsistent reports',()=>{
  assert.equal(verifyIntegrationReport(passed),1);
  for(const report of [{},{...passed,success:false},{...passed,numPendingTests:1},{...passed,numTodoTests:1},
    {...passed,testResults:[]},{...passed,numTotalTests:2},
    {...passed,testResults:[{status:'passed',assertionResults:[{status:'pending'}]}]}]) {
    assert.throws(()=>verifyIntegrationReport(report));
  }
});
test('database reset requires the explicit isolated localhost fixture identity',()=>{
  const env={ROCKDEV_INTEGRATION_ISOLATED:'1',ROCKDEV_TEST_DATABASE_PORT:'55487',
    ROCKDEV_TEST_DATABASE_URL:'postgresql://rockdev_owner:rockdev-integration-password-only-0001@127.0.0.1:55487/rockdev'};
  assert.equal(isolatedDatabaseUrl(env).hostname,'127.0.0.1');
  for(const replacement of [{ROCKDEV_INTEGRATION_ISOLATED:''},{ROCKDEV_TEST_DATABASE_PORT:'5432'},
    {ROCKDEV_TEST_DATABASE_URL:env.ROCKDEV_TEST_DATABASE_URL.replace('127.0.0.1','production.invalid')}]) {
    assert.throws(()=>isolatedDatabaseUrl({...env,...replacement}));
  }
});

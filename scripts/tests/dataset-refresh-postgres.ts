/** Run only inside the image on a disposable, fully migrated fixture database. */
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {datasetRefreshStatus,requestDatasetCheck} from '../../services/api/src/rockdev/dataset-refresh-service.js';
import type {DatabasePool} from '../../services/api/src/database.js';
import {requestLandRefresh} from '../../services/api/src/rockdev/land-context-service.js';
const connectionString=process.env.ROCKDEV_REFRESH_FIXTURE_URL;
if(!connectionString)throw Error('Dedicated refresh fixture required');
const url=new URL(connectionString);
if(url.hostname!=='rockdev-refresh-fixture'||url.pathname!=='/rockdev'||url.username!=='rockdev_owner'||url.password)throw Error('Only the isolated trust-auth fixture is allowed');
const pool=new pg.Pool({connectionString,max:4,options:'-c role=rockdev_api'}) as DatabasePool,actor=randomUUID(),requestId=randomUUID();
try{
  // A fresh fixture starts with unconfigured land sources. Configure through
  // the same API operation as an installation, before testing unified refresh.
  await requestLandRefresh(pool,{key:'cos2025'},actor,2);
  const before=await datasetRefreshStatus(pool);
  assert(before.sources.some(s=>s.key==='osm-portugal'&&s.intervalDays===7));
  assert(before.sources.some(s=>s.key==='geology'&&s.intervalDays===90));
  await Promise.all([requestDatasetCheck(pool,'osm-portugal',{requestId},actor),requestDatasetCheck(pool,'osm-portugal',{requestId},actor)]);
  assert.equal((await pool.query('SELECT count(*)::int n FROM rockdev.dataset_refresh_requests WHERE id=$1',[requestId])).rows[0].n,1);
  assert.equal((await pool.query('SELECT count(*)::int n FROM rockdev.audit_events WHERE target_id=$1',[requestId])).rows[0].n,1);
  await assert.rejects(requestDatasetCheck(pool,'osm-portugal',{requestId},randomUUID()),/Request ID/);
  await assert.rejects(requestDatasetCheck(pool,'unknown-fixture-source',{requestId:randomUUID()},actor),/Unknown dataset/);
  await requestDatasetCheck(pool,'cos',{requestId:randomUUID()},actor);
  assert.equal((await pool.query("SELECT state FROM rockdev.land_data_sources WHERE key='cos2025'")).rows[0].state,'PENDING');
  const after=await datasetRefreshStatus(pool);
  assert.equal(after.sources.find(s=>s.key==='cos')?.state,'QUEUED');
  console.log(JSON.stringify({passed:true,sources:after.sources.length,checks:['status schemas','concurrent request idempotence','audit','actor binding','unknown source rejection','land check transaction']}));
}finally{await pool.end();}

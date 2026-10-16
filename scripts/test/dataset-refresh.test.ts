import {afterAll,beforeAll,describe,expect,it} from 'vitest';
import {mkdtemp,readFile,rm,writeFile,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {DatasetObservationSchema,nextDatasetCheck} from '@topomare/rockdev-contracts';
import {discoverLandEdition} from '../../services/land-data-worker/src/source-discovery.js';
import {boundedJson,latestCompatibleProtomaps} from '../lib/dataset-refresh-providers.js';
import {normalizedDgtItems} from '../lib/dataset-refresh-dgt.js';
import {claimDatasetCheck,finishDatasetCheck,failDatasetCheck,claimDatasetBuild,checkpointDatasetBuild,releaseDatasetBuild,recordDatasetPublication} from '../lib/dataset-refresh-state.js';

describe('provider refresh boundaries',()=>{
  it('compares DGT inventory content independently of request order and timestamps',()=>{
    const a={collectionId:'lidar',itemId:'a',assetKey:'data',stableMetadataSha256:'a'.repeat(64)},b={...a,itemId:'b'};
    expect(normalizedDgtItems([b,a])).toEqual(normalizedDgtItems([{...a,checkedAt:'2026-10-16'},b]));
    expect(normalizedDgtItems([a])).not.toEqual(normalizedDgtItems([{...a,stableMetadataSha256:'b'.repeat(64)}]));
  });
  it('checks weekly/monthly/quarterly while retrying failures tomorrow',()=>{
    const at=new Date('2026-10-16T00:00:00Z');
    expect(nextDatasetCheck(at,7,'SUCCESS').toISOString()).toBe('2026-10-23T00:00:00.000Z');
    expect(nextDatasetCheck(at,30,'SUCCESS').toISOString()).toBe('2026-11-15T00:00:00.000Z');
    expect(nextDatasetCheck(at,90,'FAILED').toISOString()).toBe('2026-10-17T00:00:00.000Z');
    expect(nextDatasetCheck(at,90,'DEFERRED').toISOString()).toBe('2026-10-16T00:15:00.000Z');
  });
  it('discovers newer editions without trusting a catalog download host',()=>{
    const at=new Date('2026-10-16T00:00:00Z');
    const cos=discoverLandEdition('cos2025','COS2025v1 COS2026v2 https://attacker.invalid/COS2026v2',at);
    expect(cos).toMatchObject({datasetKey:'cos',storageKey:'cos2025',edition:'COS2026v2-S2',url:'https://geo2.dgterritorio.gov.pt/cos/S2/COS2026/COS2026v2-S2-gpkg.zip'});
    expect(discoverLandEdition('ifap-baldios2025','./resources/2025/Baldios.gpkg ./resources/2026/Baldios.gpkg',at).edition).toBe('2026');
    expect(()=>discoverLandEdition('cos2025','COS2099v1',at)).toThrow();
    expect(()=>discoverLandEdition('ifap-baldios2025','no inventory',at)).toThrow();
  });
  it('stays on the compatible Protomaps schema and requires source digests',()=>{
    const build=(key:string,version:string)=>({key,version,size:100,md5sum:'a'.repeat(32)});
    expect(latestCompatibleProtomaps([build('20261015.pmtiles','v4.15.2'),build('20261016.pmtiles','5.0.0')]).key).toBe('20261015.pmtiles');
    expect(()=>latestCompatibleProtomaps([{key:'20261016.pmtiles',version:'4.1.0',size:100}])).toThrow(/digest/);
    expect(()=>latestCompatibleProtomaps([build('../../outside.pmtiles','4.1.0')])).toThrow();
  });
  it('refuses oversized receipts and symlinks',async()=>{
    const root=await mkdtemp(join(tmpdir(),'rockdev-refresh-receipt-'));
    try{await writeFile(join(root,'input.json'),'{}');await symlink(join(root,'input.json'),join(root,'link.json'));
      await expect(boundedJson(join(root,'input.json'),1)).rejects.toThrow();
      await expect(boundedJson(join(root,'link.json'))).rejects.toThrow();
    }finally{await rm(root,{recursive:true,force:true});}
  });
});

// This suite creates its own database. It cannot connect to production names or
// run against a remote endpoint, and drops exactly that database in teardown.
describe.skipIf(!process.env.ROCKDEV_REFRESH_TEST_DATABASE_URL)('refresh leases and immutable history',()=>{
  const endpoint=process.env.ROCKDEV_REFRESH_TEST_DATABASE_URL!,name='refresh_test_'+randomUUID().replaceAll('-','');
  let owner:pg.Pool,pool:pg.Pool;
  beforeAll(async()=>{
    const url=new URL(endpoint);if(url.hostname!=='127.0.0.1'||url.pathname!=='/postgres'||url.port!=='55439')throw Error('Dedicated local test cluster required');
    owner=new pg.Pool({connectionString:endpoint});await owner.query(`CREATE DATABASE ${name}`);url.pathname='/'+name;
    pool=new pg.Pool({connectionString:url.href,max:4});
    await pool.query(`CREATE SCHEMA rockdev; CREATE TABLE rockdev.land_data_sources(key text PRIMARY KEY);
      CREATE TABLE rockdev.dgt_acquisition_previews(id uuid PRIMARY KEY); CREATE TABLE rockdev.dgt_acquisition_jobs(id uuid PRIMARY KEY);
      CREATE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql AS $$BEGIN RAISE EXCEPTION 'immutable'; END$$;`);
    await pool.query(await readFile(new URL('../../db/migrations/317_dataset_refresh.sql',import.meta.url),'utf8'));
    await pool.query('UPDATE rockdev.dataset_refresh_schedules SET enabled=false');
  });
  afterAll(async()=>{await pool?.end();if(owner){await owner.query(`DROP DATABASE ${name}`);await owner.end();}});
  const observation=(fingerprint:string)=>DatasetObservationSchema.parse({fingerprint:fingerprint.repeat(64),sourcePublishedAt:null,evidence:{complete:true}});
  it('serializes check claims, detects unchanged content, and retains every check',async()=>{
    await pool.query("UPDATE rockdev.dataset_refresh_schedules SET enabled=true WHERE key='osm-portugal'");
    const [a,b]=await Promise.all([claimDatasetCheck(pool),claimDatasetCheck(pool)]);
    const claim=a??b;expect(claim).toBeTruthy();expect(Number(!!a)+Number(!!b)).toBe(1);
    const result=await finishDatasetCheck(pool,claim!,observation('a'));expect(result.changed).toBe(true);
    await expect(finishDatasetCheck(pool,claim!,observation('b'))).rejects.toThrow(/lease/);
    await pool.query("UPDATE rockdev.dataset_refresh_schedules SET next_check_at='epoch' WHERE key='osm-portugal'");
    const next=await claimDatasetCheck(pool);expect((await finishDatasetCheck(pool,next!,observation('a'))).changed).toBe(false);
    expect((await pool.query('SELECT count(*)::int n FROM rockdev.dataset_refresh_versions')).rows[0].n).toBe(1);
    expect((await pool.query('SELECT count(*)::int n FROM rockdev.dataset_refresh_checks')).rows[0].n).toBe(2);
    await expect(pool.query('DELETE FROM rockdev.dataset_refresh_checks')).rejects.toThrow(/immutable/);
  });
  it('keeps check-now requests made during a check due',async()=>{
    await pool.query("UPDATE rockdev.dataset_refresh_schedules SET next_check_at='epoch' WHERE key='osm-portugal'");
    const claim=(await claimDatasetCheck(pool))!;
    await pool.query("UPDATE rockdev.dataset_refresh_schedules SET requested_generation=requested_generation+1 WHERE key='osm-portugal'");
    await finishDatasetCheck(pool,claim,observation('a'));
    expect(await claimDatasetCheck(pool)).toBeTruthy();
    await pool.query("UPDATE rockdev.dataset_refresh_schedules SET claim_until='epoch'");
    const recovered=(await claimDatasetCheck(pool))!;await failDatasetCheck(pool,recovered,'provider unavailable');
    const row=(await pool.query('SELECT state,failure,next_check_at>clock_timestamp()+interval \'23 hours\' retry FROM rockdev.dataset_refresh_schedules WHERE key=$1',['osm-portugal'])).rows[0];
    expect(row).toMatchObject({state:'FAILED',failure:'provider unavailable',retry:true});
  });
  it('resumes completed stages after lease loss and publishes only with a current claim',async()=>{
    const build=(await claimDatasetBuild(pool))!;expect(build.stage).toBe('acquire');
    await checkpointDatasetBuild(pool,build,'geographic-extract',{completed:['acquire','trails']});
    const retry=(await claimDatasetBuild(pool))!;expect(retry.checkpoint).toEqual({completed:['acquire','trails']});
    await pool.query("UPDATE rockdev.dataset_refresh_jobs SET claim_until='epoch' WHERE version_id=$1",[retry.versionId]);
    const recovered=(await claimDatasetBuild(pool))!;
    await expect(recordDatasetPublication(pool,retry,{id:randomUUID()})).rejects.toThrow(/lease/);
    await recordDatasetPublication(pool,recovered,{id:randomUUID(),imported:true});
    expect(await claimDatasetBuild(pool)).toBeNull();
    expect((await pool.query('SELECT active_version_id FROM rockdev.dataset_refresh_schedules WHERE key=$1',['osm-portugal'])).rows[0].active_version_id).toBe(build.versionId);
  });
  it('supersedes a failed stale input when a new source observation arrives',async()=>{
    const check=async(hash:string)=>{await pool.query("UPDATE rockdev.dataset_refresh_schedules SET next_check_at='epoch' WHERE key='osm-portugal'");return finishDatasetCheck(pool,(await claimDatasetCheck(pool))!,observation(hash));};
    const old=await check('b'),job=(await claimDatasetBuild(pool))!;await releaseDatasetBuild(pool,job,'Latest provider URL moved');
    const fresh=await check('c');expect(fresh.versionId).not.toBe(old.versionId);
    expect((await pool.query('SELECT state FROM rockdev.dataset_refresh_jobs WHERE version_id=$1',[old.versionId])).rows[0].state).toBe('SUPERSEDED');
    expect((await claimDatasetBuild(pool))?.versionId).toBe(fresh.versionId);
  });
});

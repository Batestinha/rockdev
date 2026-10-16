import assert from 'node:assert/strict';
import {createHash,randomUUID} from 'node:crypto';
import {mkdtemp,readFile,writeFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import pg from 'pg';
import {canonicalJson,ApproachNetworkManifestSchema} from '@topomare/rockdev-contracts';
import {importGeographicSearch} from '../import-geographic-search.js';
import {exportGeographicSnapshot,installGeographicSnapshot} from '../geographic-snapshot-copy.js';
import {activateGeographicSnapshot} from '../activate-geographic-snapshot.js';
const url=new URL(process.env.ROCKDEV_REFRESH_FIXTURE_URL??'https://invalid.test');
if(url.hostname!=='rockdev-refresh-fixture'||url.pathname!=='/rockdev'||url.username!=='rockdev_owner'||url.password)throw Error('Only the dedicated isolated fixture is allowed');
const destination=new pg.Pool({connectionString:url.href,max:2}),name='refresh_classifier_'+randomUUID().replaceAll('-','');
const root=await mkdtemp(join(tmpdir(),'refresh-geographic-fixture-'));
const hash=(x:string)=>createHash('sha256').update(x).digest('hex');let staging:pg.Pool|undefined,created=false;
try{
  await destination.query(`CREATE DATABASE ${name}`);created=true;url.pathname='/'+name;
  staging=new pg.Pool({connectionString:url.href,max:2});
  await staging.query(await readFile(new URL('../geographic-refresh-staging.sql',import.meta.url),'utf8'));
  const versions=[];
  for(let n=0;n<2;n++){
    const sourceSha256=hash(randomUUID()),features=Array.from({length:300},(_,i)=>({type:'Feature',id:'node/'+i,
      geometry:{type:'Point',coordinates:i<100?[-9.09,38.44]:i<200?[-16.91,32.65]:[-25.67,37.74]},
      properties:{'@id':String(i+1),'@type':'node',name:'São Pedro '+i,place:'town'}}));
    const bytes=features.map(f=>JSON.stringify(f)).join('\n')+'\n',file=join(root,'features-'+n+'.jsonl');await writeFile(file,bytes);
    const extraction={schemaVersion:6,contract:'topomare.rockdev.osm-geographic-extraction.v6',sourceUrl:'https://fixture.invalid/isolated.osm.pbf',sourceSha256,
      sourceByteSize:123,snapshotAt:'2026-10-16T00:00:00Z',license:'ODbL-1.0',attribution:'Synthetic isolated test',featureSha256:hash(bytes),featureByteSize:Buffer.byteLength(bytes),
      counts:{points:300,lines:0,areas:0,invalidGeometry:0,oversizedGeometry:0,waterAreas:0,invalidWaterGeometry:0},implementationSha256:'f'.repeat(64)};
    const imported=await importGeographicSearch(staging,file,extraction);
    const copy=join(root,'copy-'+n),receipt=await exportGeographicSnapshot(staging,imported.snapshot.snapshotId,copy,'a'.repeat(64));
    await installGeographicSnapshot(destination,copy,receipt,{activate:false});
    assert.equal((await destination.query('SELECT active FROM rockdev.geographic_search_snapshots WHERE snapshot_id=$1',[imported.snapshot.snapshotId])).rows[0].active,false);
    assert.equal((await destination.query('SELECT count(*)::int n FROM rockdev.discovery_water_snapshots WHERE snapshot_id=$1',[imported.snapshot.snapshotId])).rows[0].n,1);
    const releaseId='fixture-'+randomUUID(),network=ApproachNetworkManifestSchema.parse({schemaVersion:1,contract:'topomare.rockdev.approach-network.v1',releaseId,createdAt:extraction.snapshotAt,
      source:{kind:'OSM_HIGHWAY',snapshot:extraction.snapshotAt,sha256:sourceSha256,license:'ODbL-1.0',attribution:'Isolated fixture'},
      shards:[{shardId:'fixture',bounds:[-10,36,-6,43],sha256:'b'.repeat(64),byteSize:100,path:'approach-network/fixture.json'}]});
    await destination.query('INSERT INTO rockdev.approach_network_releases(release_id,manifest_sha256,manifest) VALUES($1,$2,$3)',[releaseId,hash(canonicalJson(network)),canonicalJson(network)]);
    versions.push({snapshotId:imported.snapshot.snapshotId,sourceSha256,approachReleaseId:releaseId});
  }
  const previous=(await destination.query('SELECT snapshot_id FROM rockdev.geographic_search_snapshots WHERE active')).rows[0]?.snapshot_id??null;
  await activateGeographicSnapshot(destination,{...versions[0],expectedPreviousSnapshotId:previous});
  await assert.rejects(activateGeographicSnapshot(destination,{...versions[1],approachReleaseId:versions[0]!.approachReleaseId,expectedPreviousSnapshotId:versions[0]!.snapshotId}),/bound OSM/);
  await activateGeographicSnapshot(destination,{...versions[1],expectedPreviousSnapshotId:versions[0]!.snapshotId});
  await assert.rejects(activateGeographicSnapshot(destination,{...versions[0],expectedPreviousSnapshotId:'another-publisher'}),/changed/);
  await activateGeographicSnapshot(destination,{...versions[0],expectedPreviousSnapshotId:versions[1]!.snapshotId});
  assert.equal((await destination.query('SELECT network_release_id FROM rockdev.shared_approach_runtime_state WHERE singleton')).rows[0].network_release_id,versions[0]!.approachReleaseId);
  console.log(JSON.stringify({passed:true,checks:['isolated classifier schema','all three territories','COPY install remains inactive','water receipt','matching graph activation','foreign graph rejected','concurrent cutover rejected','matched rollback']}));
}finally{
  await staging?.end();if(created)await destination.query(`DROP DATABASE ${name}`);await destination.end();await rm(root,{recursive:true,force:true});
}

import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {randomUUID} from 'node:crypto';
import pg from 'pg';
import {activateQualifiedVectorOverlays} from '../activate-qualified-vector-overlays.js';
import {OVERLAY_DISPLAY_BUILD_LOCK} from '../../services/api/src/rockdev/overlay-display-builder.js';
const url=process.env.ROCKDEV_DISPLAY_FIXTURE_DATABASE_URL;
assert(url&&new URL(url).hostname==='127.0.0.1'&&new URL(url).port==='55491','Dedicated local fixture required');
const pool=new pg.Pool({connectionString:url,max:2}),db=await pool.connect();
const layerA=randomUUID(),layerB=randomUUID(),sourceA=randomUUID(),sourceB=randomUUID();
try{
  await db.query(`CREATE SCHEMA rockdev;CREATE FUNCTION rockdev.national_immutable_record() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'immutable'; END $$;
    CREATE TABLE rockdev.land_data_sources(key text PRIMARY KEY,enabled boolean,active_release_id uuid,state text,next_refresh_at timestamptz)`);
  await db.query(await readFile(new URL('../../db/migrations/313_vector_overlay_display.sql',import.meta.url),'utf8'));
  await db.query("INSERT INTO rockdev.land_data_sources VALUES('cos2025',true,$1,'READY',clock_timestamp()+interval '30 days'),('ifap-baldios2025',true,$2,'READY',clock_timestamp()+interval '30 days')",[sourceA,sourceB]);
  const release=async(layerId:string,key:string,sourceKey:string,sourceId:string,wrongBinding=false)=>{
    const releaseId=randomUUID(),bindings=[{kind:'LAND',key:sourceKey,releaseId:sourceId}];
    const descriptor={id:layerId,key,title:key,group:'CUSTOM',color:'#c7a68b',snapshotId:sourceId,status:'READY',failure:null,selectable:true,
      sourceUrl:'https://example.invalid/source',metadataUrl:null,attribution:'Fixture',license:'Fixture',acquiredAt:new Date().toISOString(),sourceDate:null,featureCount:1,
      tiles:`/v2/rockdev/overlays/${layerId}/${releaseId}/tiles/{z}/{x}/{y}.mvt`,displayReleaseId:releaseId,sourceBindings:bindings,geologyRevision:null};
    await db.query('INSERT INTO rockdev.overlay_display_releases(id,layer_id,fingerprint,processing_version,descriptor,source_bindings) VALUES($1,$2,$3,1,$4,$5)',
      [releaseId,layerId,releaseId.replaceAll('-','').repeat(2),JSON.stringify(descriptor),JSON.stringify(wrongBinding?[]:bindings)]);
    return {layerId,releaseId};
  };
  const old=[await release(layerA,'land.classification','cos2025',sourceA),await release(layerB,'land.ownership','ifap-baldios2025',sourceB)];
  const qualified=[await release(layerA,'land.classification','cos2025',sourceA),await release(layerB,'land.ownership','ifap-baldios2025',sourceB)];
  const active=async()=>(await db.query('SELECT layer_id AS "layerId",release_id AS "releaseId" FROM rockdev.overlay_display_activation ORDER BY layer_id')).rows;
  const sorted=(items:typeof old)=>[...items].sort((a,b)=>a.layerId.localeCompare(b.layerId));
  await activateQualifiedVectorOverlays(pool,old);
  await assert.rejects(activateQualifiedVectorOverlays(pool,[qualified[0],{layerId:layerB,releaseId:randomUUID()}]),/missing/);
  assert.deepEqual(await active(),sorted(old),'A missing second release cannot publish the first');
  await db.query("UPDATE rockdev.land_data_sources SET enabled=false WHERE key='ifap-baldios2025'");
  await assert.rejects(activateQualifiedVectorOverlays(pool,qualified),/no longer permitted/);
  assert.deepEqual(await active(),sorted(old),'Revoked source leaves the entire active batch intact');
  await db.query("UPDATE rockdev.land_data_sources SET enabled=true WHERE key='ifap-baldios2025'");
  await db.query('SELECT pg_advisory_lock(hashtextextended($1,0))',[OVERLAY_DISPLAY_BUILD_LOCK]);
  try{await assert.rejects(activateQualifiedVectorOverlays(pool,qualified),/builder is running/);}
  finally{await db.query('SELECT pg_advisory_unlock(hashtextextended($1,0))',[OVERLAY_DISPLAY_BUILD_LOCK]);}
  assert.deepEqual(await active(),sorted(old));
  const wrong=await release(layerB,'land.ownership','ifap-baldios2025',sourceB,true);
  await assert.rejects(activateQualifiedVectorOverlays(pool,[qualified[0],wrong]),/identity differs/);
  assert.deepEqual(await active(),sorted(old));
  await assert.rejects(activateQualifiedVectorOverlays(pool,[qualified[0],qualified[0]]),/unique/);
  // A newer source/release can appear after qualification. Promotion must not
  // rebuild or silently substitute it for the tested immutable release.
  const newerSource=randomUUID();await release(layerA,'land.classification','cos2025',newerSource);
  await db.query("UPDATE rockdev.land_data_sources SET active_release_id=$1 WHERE key='cos2025'",[newerSource]);
  assert.deepEqual(await activateQualifiedVectorOverlays(pool,qualified),qualified);
  assert.deepEqual(await active(),sorted(qualified));
  console.log(JSON.stringify({passed:true,checks:['atomic missing-release rejection','atomic source revocation rejection','exclusive builder lock','descriptor binding identity','duplicate IDs rejected','only qualified IDs promoted after source changes']}));
}finally{db.release();await pool.end();}

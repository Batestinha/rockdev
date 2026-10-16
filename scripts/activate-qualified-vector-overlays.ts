/** Promote exactly the immutable releases qualified by the deployment runner. */
import {constants} from 'node:fs';
import {open} from 'node:fs/promises';
import {isAbsolute} from 'node:path';
import {pathToFileURL} from 'node:url';
import {z} from 'zod';
import {OverlayLayerV2Schema,OverlaySourceBindingSchema} from '@topomare/rockdev-contracts';
import {createDatabasePool,type DatabasePool} from '../services/api/src/database.js';
import {discoveryDigest,discoveryTransaction} from '../services/api/src/rockdev/discovery-support.js';
import {OVERLAY_DISPLAY_BUILD_LOCK} from '../services/api/src/rockdev/overlay-display-builder.js';
import {displaySourceHealth} from '../services/api/src/rockdev/overlay-display-service.js';

const QualifiedReleases=z.array(z.object({layerId:z.string().uuid(),releaseId:z.string().uuid()}).strip()).min(1).max(128)
  .refine(items=>new Set(items.map(i=>i.layerId)).size===items.length&&new Set(items.map(i=>i.releaseId)).size===items.length,
    'Qualified layer and release IDs must be unique');

export async function activateQualifiedVectorOverlays(pool:DatabasePool,inventory:unknown){
  const releases=QualifiedReleases.parse(inventory);
  await discoveryTransaction(pool,async db=>{
    await db.query("SET LOCAL statement_timeout='10s'");
    const lock=await db.query('SELECT pg_try_advisory_xact_lock(hashtextextended($1,0)) locked',[OVERLAY_DISPLAY_BUILD_LOCK]);
    if(!lock.rows[0]?.locked)throw Error('Another display builder is running');
    for(const release of releases){
      const row=(await db.query('SELECT descriptor,source_bindings FROM rockdev.overlay_display_releases WHERE id=$1 AND layer_id=$2',
        [release.releaseId,release.layerId])).rows[0];
      if(!row)throw Error('Qualified display release is missing');
      const layer=OverlayLayerV2Schema.parse(row.descriptor),bindings=OverlaySourceBindingSchema.array().max(32).parse(row.source_bindings);
      if(layer.id!==release.layerId||layer.displayReleaseId!==release.releaseId||discoveryDigest(bindings)!==discoveryDigest(layer.sourceBindings))
        throw Error('Qualified display release identity differs');
      if(!(await displaySourceHealth(db,bindings)).allowed)throw Error('Qualified display source is no longer permitted');
      await db.query(`INSERT INTO rockdev.overlay_display_activation(layer_id,release_id,failure,attempted_at) VALUES($1,$2,NULL,clock_timestamp())
        ON CONFLICT(layer_id) DO UPDATE SET release_id=excluded.release_id,failure=NULL,attempted_at=excluded.attempted_at`,[release.layerId,release.releaseId]);
    }
  });
  return releases;
}

async function boundedFile(path:string,maximum:number,credential=false){
  if(!isAbsolute(path))throw Error('Absolute operator input required');
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{
    const info=await file.stat();
    if(!info.isFile()||info.size>maximum||(credential&&(info.mode&0o077)!==0))throw Error('Invalid operator input boundary');
    return await file.readFile('utf8');
  }finally{await file.close();}
}
async function main(){
  const path=process.env.ROCKDEV_DATABASE_URL_FILE,inventoryPath=process.argv[2];
  if(!path||!inventoryPath||process.argv.length!==3)throw Error('Private Rockdev credential and qualified inventory path required');
  const url=(await boundedFile(path,4096,true)).trim(),endpoint=new URL(url);
  if(endpoint.pathname!=='/rockdev'||endpoint.hostname!=='database'||endpoint.username!=='rockdev_owner')throw Error('Dedicated Rockdev owner boundary required');
  const inventory=JSON.parse(await boundedFile(inventoryPath,65536));
  if(process.getuid?.()===0){process.setgroups!([]);process.setgid!(62004);process.setuid!(62004);}
  const pool=createDatabasePool(url);
  try{
    const releases=await activateQualifiedVectorOverlays(pool,inventory);
    console.log(JSON.stringify({event:'vector-overlay-release',activated:true,releases}));
  }finally{await pool.end();}
}
if(process.argv[1]&&import.meta.url===pathToFileURL(process.argv[1]).href)await main();

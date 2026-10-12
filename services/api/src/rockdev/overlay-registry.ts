import {ICNF_OVERLAY_MANIFEST_VERSION,ICNF_OVERLAY_SOURCES} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {discoveryTransaction,discoveryUuid,discoveryFail} from './discovery-support.js';

/** Explicit installation only. Running a migration or starting the API never
 * enables downloads. Retrying installation preserves operator source settings. */
export async function installIcnfOverlays(pool:DatabasePool,actor:string){
  return discoveryTransaction(pool,async db=>{
    await db.query("SELECT pg_advisory_xact_lock(hashtextextended('icnf-overlay-manifest',0))");
    for(const definition of ICNF_OVERLAY_SOURCES){
      const id=discoveryUuid('rockdev-overlay:'+definition.key),config={url:definition.url,
        idProperty:definition.idProperty,nameProperty:definition.nameProperty,readMetadata:true,
        ...(definition.queryMode?{queryMode:definition.queryMode}:{})};
      const existing=(await db.query<{id:string}>('SELECT id FROM rockdev.scanning_source_packages WHERE key=$1',[definition.key])).rows[0];
      if(existing&&existing.id!==id)discoveryFail('overlay_source_key_conflict','An existing source uses a reserved ICNF key');
      await db.query(`INSERT INTO rockdev.scanning_source_packages(id,key,label,adapter_key,adapter_kind,adapter_config,refresh_days,enabled,created_by)
        VALUES($1,$2,$3,'arcgis-feature-service','LIVE_SERVICE',$4,30,$5,$6) ON CONFLICT(id) DO NOTHING`,
        [id,definition.key,definition.title,JSON.stringify(config),definition.publicationAllowed,actor]);
      await db.query(`INSERT INTO rockdev.overlay_sources(source_id,definition,manifest_version,publication_allowed)
        VALUES($1,$2,$3,$4) ON CONFLICT(source_id) DO NOTHING`,
        [id,JSON.stringify(definition),ICNF_OVERLAY_MANIFEST_VERSION,definition.publicationAllowed]);
      // Version 2 repairs the provider's null-geometry MapServer response. Only
      // the registered adapter changes; existing snapshots and operator settings survive.
      if(definition.key==='icnf.refloa-aicnf'){
        const changed=await db.query(`UPDATE rockdev.scanning_source_packages p SET adapter_config=$2,
          revision=revision+1,next_refresh_at=clock_timestamp(),updated_at=clock_timestamp()
          FROM rockdev.overlay_sources o WHERE p.id=$1 AND o.source_id=p.id AND o.manifest_version<2`,[id,JSON.stringify(config)]);
        if(changed.rowCount)await db.query(`UPDATE rockdev.overlay_sources SET definition=$2,manifest_version=$3 WHERE source_id=$1`,
          [id,JSON.stringify(definition),ICNF_OVERLAY_MANIFEST_VERSION]);
      }
    }
    return {schemaVersion:1,registered:ICNF_OVERLAY_SOURCES.length};
  });
}

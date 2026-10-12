import {setImmediate} from 'node:timers/promises';
import {gunzipSync} from 'node:zlib';
import {LandReleaseSchema} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {LandContextService} from './land-context-service.js';
import {discoveryTransaction,discoveryUuid,type DiscoveryDatabase} from './discovery-support.js';

/** Builds one immutable, indexed mask for each pair of retained source editions.
 * Water is class 9; wetlands and exposed land classes remain land. */
export async function ensureIcnfLandMask(pool:DatabasePool,signal?:AbortSignal){
  return discoveryTransaction(pool,async db=>{
    if(!(await db.query<{locked:boolean}>("SELECT pg_try_advisory_xact_lock(hashtextextended('icnf-land-mask',0)) locked")).rows[0]!.locked)return undefined;
    await db.query("SET LOCAL statement_timeout='30s'");await db.query("SET LOCAL work_mem='8MB'");
    const source=(await db.query(`SELECT r.manifest FROM rockdev.land_data_sources s JOIN rockdev.land_data_releases r ON r.id=s.active_release_id
      WHERE s.key='cos2025' AND s.enabled`)).rows[0];
    const boundary=(await db.query<{id:string;source_sha256:string}>(`SELECT id,source_sha256 FROM rockdev.dgt_reviewed_mainland_boundaries ORDER BY reviewed_at DESC,id LIMIT 1`)).rows[0];
    if(!source||!boundary)return undefined;
    const land=LandReleaseSchema.parse(source.manifest),id=discoveryUuid(`icnf-land-mask:1:${land.id}:${boundary.id}`);
    if((await db.query('SELECT 1 FROM rockdev.icnf_terrestrial_masks WHERE id=$1',[id])).rowCount)return id;
    const snapshot=await new LandContextService(pool).snapshot(land);
    try{
      const manifest={schemaVersion:1,scope:'Portugal mainland',boundaryId:boundary.id,boundarySha256:boundary.source_sha256,
        landReleaseId:land.id,sourceSha256:land.sourceEvidence.sha256,artifactSha256:land.artifact.sha256,
        waterRule:{field:'cos25v1_n1_c',value:'9'},sourceUrl:land.sourceUrl,edition:land.edition};
      await db.query('INSERT INTO rockdev.icnf_terrestrial_masks(id,land_release_id,boundary_id,manifest) VALUES($1,$2,$3,$4)',[id,land.id,boundary.id,JSON.stringify(manifest)]);
      await db.query(`INSERT INTO rockdev.icnf_terrestrial_mask_parts(mask_id,kind,part,geometry)
        SELECT $1,'land',row_number() OVER()::int,ST_Transform(g,3857) FROM rockdev.dgt_reviewed_mainland_boundaries b
        CROSS JOIN LATERAL ST_Subdivide(b.boundary,256) p(g) WHERE b.id=$2`,[id,boundary.id]);
      const rows=snapshot.db.prepare(`SELECT p.geometry FROM parts p JOIN features f ON f.feature_id=p.feature_id
        WHERE cast(json_extract(f.properties,'$.cos25v1_n1_c') AS TEXT)='9'`).iterate();
      let count=0,offset=0,batch:unknown[]=[],bytes=0;const deadline=Date.now()+15*60_000;
      const flush=async()=>{
        if(!batch.length)return;
        const result=await db.query<{maximum:number}>(`WITH inserted AS(
          INSERT INTO rockdev.icnf_terrestrial_mask_parts(mask_id,kind,part,geometry)
          SELECT $1,'water',$3::int+row_number() OVER()::int,g FROM jsonb_array_elements($2::jsonb) input(value)
          CROSS JOIN LATERAL ST_Subdivide(ST_Transform(ST_SetSRID(ST_GeomFromGeoJSON(input.value),4326),3857),256) p(g)
          RETURNING part) SELECT coalesce(max(part),$3)::int maximum FROM inserted`,[id,JSON.stringify(batch),offset]);
        offset=result.rows[0]!.maximum;batch=[];bytes=0;await setImmediate();
      };
      for(const row of rows){
        signal?.throwIfAborted();if(++count>200000||Date.now()>deadline)throw Error('Land mask exceeds its acquisition bound');
        const packet=gunzipSync(row.geometry as Uint8Array,{maxOutputLength:1024**2});
        batch.push(JSON.parse(packet.toString('utf8')));bytes+=packet.length;
        if(batch.length>=32||bytes>=2*1024**2)await flush();
      }
      await flush();if(!count)throw Error('COS open-water classification is missing');
      return id;
    }finally{snapshot.close();}
  });
}

export async function icnfLandContains(db:DiscoveryDatabase,maskId:string,coordinate:[number,number]){
  if(Math.abs(coordinate[1])>85)return false;
  return (await db.query<{land:boolean}>(`WITH point AS(SELECT ST_Transform(ST_SetSRID(ST_MakePoint($2,$3),4326),3857) g)
    SELECT EXISTS(SELECT 1 FROM rockdev.icnf_terrestrial_mask_parts p,point WHERE mask_id=$1 AND kind='land' AND ST_Covers(p.geometry,point.g))
      AND NOT EXISTS(SELECT 1 FROM rockdev.icnf_terrestrial_mask_parts p,point WHERE mask_id=$1 AND kind='water' AND ST_Covers(p.geometry,point.g)) land`,[maskId,...coordinate])).rows[0]!.land;
}

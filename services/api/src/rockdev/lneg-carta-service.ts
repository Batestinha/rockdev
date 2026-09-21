import {createReadStream} from 'node:fs';
import {CartaReleaseSchema,LocalCartaResponseSchema,CartaSheetSchema,DiscoveryArtifactSchema,
  type CartaSheet,type DiscoveryArtifact} from '@topomare/rockdev-contracts';
import {PublishedRasterReader} from '@topomare/rockdev-map-delivery';
import type {DatabasePool} from '../database.js';
import {DiscoveryArtifactStore} from './discovery-artifact-store.js';
import {discoveryDigest,discoveryFail,discoveryTransaction} from './discovery-support.js';

/** Immutable release import. Activation changes map context only; the scanning
 * compiler continues using the input snapshots frozen in its applied revision. */
export async function importCartaRelease(pool:DatabasePool,raw:unknown,actor:string|null,store=new DiscoveryArtifactStore(),artifactsVerified=false){
  const packet=CartaReleaseSchema.parse(raw),{id,manifestSha256,...content}=packet;
  if(discoveryDigest(content)!==manifestSha256)discoveryFail('carta_digest','Carta manifest changed');
  if(Buffer.byteLength(JSON.stringify(packet))>128*1024**2)discoveryFail('carta_budget','Carta release exceeds its manifest budget');
  const artifacts=new Map<string,DiscoveryArtifact>();
  if(packet.review)artifacts.set(packet.review.report.sha256,packet.review.report);
  for(const sheet of packet.sheets){
    for(const original of sheet.originals)artifacts.set(original.artifact.sha256,original.artifact);
    for(const symbol of sheet.legend)if(symbol.swatch)artifacts.set(symbol.swatch.sha256,symbol.swatch);
    if(sheet.tiles)artifacts.set(sheet.tiles.artifact.sha256,sheet.tiles.artifact);
  }
  if(!artifactsVerified)for(const artifact of artifacts.values())await store.verify(artifact);
  const reader=new PublishedRasterReader(a=>store.path(a));
  for(const sheet of packet.sheets)if(sheet.tiles)await reader.verifyRasterArchive(sheet.tiles.artifact,sheet.tiles.minimumZoom,sheet.tiles.maximumZoom);
  return discoveryTransaction(pool,async db=>{
    await db.query('SELECT singleton FROM rockdev.lneg_carta_control FOR UPDATE');
    const old=(await db.query('SELECT manifest_sha256,revision FROM rockdev.lneg_carta_releases WHERE id=$1',[id])).rows[0];
    if(old){if(old.manifest_sha256!==manifestSha256)discoveryFail('carta_conflict','Carta ID binds a different immutable release');return {id,revision:String(old.revision),replayed:true};}
    const release=(await db.query(`INSERT INTO rockdev.lneg_carta_releases(id,manifest_sha256,manifest,status,ranking_allowed,exclusion_allowed,created_by)
      VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING revision::text`,[id,manifestSha256,JSON.stringify({...content,regions:undefined}),packet.status,packet.rankingAllowed,packet.exclusionAllowed,actor])).rows[0]!;
    for(const sheet of packet.sheets)await db.query(`INSERT INTO rockdev.lneg_carta_sheets(release_id,code,edition,metadata,legend,originals,tiles,geometry,alignment_error_metres,index_geometry)
      VALUES($1,$2,$3,$4,$5,$6,$7,CASE WHEN $8::text IS NULL THEN NULL ELSE ST_Multi(ST_GeomFromGeoJSON($8)) END,$9,CASE WHEN $10::text IS NULL THEN NULL ELSE ST_Multi(ST_GeomFromGeoJSON($10)) END)`,
      [id,sheet.code,sheet.edition,JSON.stringify({...sheet,legend:undefined,originals:undefined,tiles:undefined,footprint:undefined}),JSON.stringify(sheet.legend),
        JSON.stringify(sheet.originals),sheet.tiles?JSON.stringify(sheet.tiles):null,sheet.footprint?JSON.stringify(sheet.footprint):null,sheet.alignmentErrorMetres,sheet.indexFootprint?JSON.stringify(sheet.indexFootprint):null]);
    for(const region of packet.regions)await db.query(`INSERT INTO rockdev.lneg_carta_regions(release_id,code,id,symbol_id,confidence,uncertainty_metres,geometry,properties)
      VALUES($1,$2,$3,$4,$5,$6,ST_Multi(ST_GeomFromGeoJSON($7)),$8)`,[id,region.code,region.id,region.symbolId,region.confidence,region.uncertaintyMetres,JSON.stringify(region.geometry),JSON.stringify(region.properties)]);
    // GeoJSON edges are linear in their stored CRS. Densify before measuring in
    // the native CRS so long, almost-collinear edges do not become false gaps
    // through their reinterpretation as geography's great-circle segments.
    const incomplete=(await db.query(`SELECT s.code FROM rockdev.lneg_carta_sheets s LEFT JOIN LATERAL (
      SELECT ST_UnaryUnion(ST_Collect(g.geometry)) geometry FROM rockdev.lneg_carta_regions g
      WHERE g.release_id=s.release_id AND g.code=s.code) coverage ON true
      WHERE s.release_id=$1 AND s.geometry IS NOT NULL AND (coverage.geometry IS NULL
        OR ST_Area(ST_Transform(ST_Segmentize(ST_Difference(s.geometry,coverage.geometry),0.0001),3763))>1
        OR ST_Area(ST_Transform(ST_Segmentize(ST_Difference(coverage.geometry,s.geometry),0.0001),3763))>1) LIMIT 1`,[id])).rows[0];
    if(incomplete)discoveryFail('carta_incomplete_coverage','Retain explicit unknown regions over every unclassified part of the map frame: '+incomplete.code);
    if(packet.status==='VERIFIED'&&(packet.rankingAllowed||packet.exclusionAllowed)){
      const snapshot=`local-carta:${id}`;
      await db.query(`INSERT INTO rockdev.geology_snapshots(snapshot_id,source_id,source_version,source_sha256,metadata)
        VALUES($1,'local-carta-qualified',$2,$3,$4)`,[snapshot,id,manifestSha256,JSON.stringify({scaleDenominator:50000,
        localCartaReleaseId:id,maximumUncertaintyMetres:packet.regions.reduce((n,r)=>Math.max(n,r.uncertaintyMetres),25),rankingAllowed:packet.rankingAllowed,exclusionAllowed:packet.exclusionAllowed,review:packet.review})]);
      // Unknown/conflicting regions are retained as coverage barriers, so a
      // coarser unsuitable polygon cannot fill those unresolved areas.
      await db.query(`INSERT INTO rockdev.geology_units(snapshot_id,unit_id,geometry,properties)
        SELECT $1,g.code||':'||g.id,g.geometry,jsonb_build_object('localConfidence',g.confidence,'uncertaintyMetres',g.uncertainty_metres,
          'normalized',CASE WHEN g.confidence='VERIFIED' THEN jsonb_build_object('unitName',g.properties->>'name',
            'representativeLithology',g.properties->'lithology') ELSE '{}'::jsonb END)
        FROM rockdev.lneg_carta_regions g WHERE g.release_id=$2`,[snapshot,id]);
    }
    return {id,revision:release.revision,replayed:false};
  });
}
export async function activateCartaRelease(pool:DatabasePool,id:string,actor:string|null){
  return discoveryTransaction(pool,async db=>{
    await db.query('SELECT singleton FROM rockdev.lneg_carta_control FOR UPDATE');
    const release=(await db.query('SELECT revision::text FROM rockdev.lneg_carta_releases WHERE id=$1',[id])).rows[0];
    if(!release)discoveryFail('carta_missing','Carta release has not been retained');
    const changed=await db.query(`UPDATE rockdev.lneg_carta_control SET release_id=$1,revision=$2,activated_by=$3,activated_at=clock_timestamp()
      WHERE release_id IS DISTINCT FROM $1::uuid`,[id,release.revision,actor]);
    await db.query("UPDATE rockdev.geology_snapshots SET active=false WHERE source_id='local-carta-qualified' AND active AND snapshot_id<>$1",[`local-carta:${id}`]);
    await db.query("UPDATE rockdev.geology_snapshots SET active=true WHERE snapshot_id=$1 AND NOT active",[`local-carta:${id}`]);
    if(changed.rowCount)await db.query('INSERT INTO rockdev.lneg_carta_activations(release_id,actor_user_id) VALUES($1,$2)',[id,actor]);
    return {id,revision:release.revision};
  });
}

export class LocalCartaService {
  constructor(readonly pool:Pick<DatabasePool,'query'>,readonly store=new DiscoveryArtifactStore()){}
  async current(){return (await this.pool.query<{revision:string;id:string;manifest_sha256:string}>(`SELECT r.revision::text,r.id,r.manifest_sha256
    FROM rockdev.lneg_carta_control c JOIN rockdev.lneg_carta_releases r ON r.id=c.release_id`)).rows[0];}
  async sheet(code:string,revision?:string){
    const row=(await this.pool.query<{revision:string;id:string;manifest_sha256:string;metadata:object;legend:unknown;originals:unknown;tiles:unknown;footprint:unknown}>(`
      SELECT r.revision::text,r.id,r.manifest_sha256,s.metadata,s.legend,s.originals,s.tiles,ST_AsGeoJSON(s.geometry)::jsonb footprint
      FROM rockdev.lneg_carta_sheets s JOIN rockdev.lneg_carta_releases r ON r.id=s.release_id
      WHERE s.code=$1 AND r.revision=coalesce($2::bigint,(SELECT revision FROM rockdev.lneg_carta_control))`,[code,revision??null])).rows[0];
    if(!row)return null;
    return LocalCartaResponseSchema.parse({schemaVersion:1,revision:row.revision,releaseId:row.id,manifestSha256:row.manifest_sha256,
      sheet:{...row.metadata,legend:row.legend,originals:row.originals,tiles:row.tiles,footprint:row.footprint}});
  }
  async sheets(revision:string):Promise<CartaSheet[]>{
    const rows=(await this.pool.query(`SELECT s.metadata,s.legend,s.originals,s.tiles,ST_AsGeoJSON(s.geometry)::jsonb footprint
      FROM rockdev.lneg_carta_sheets s JOIN rockdev.lneg_carta_releases r ON r.id=s.release_id WHERE r.revision=$1 ORDER BY s.code LIMIT 201`,[revision])).rows;
    if(rows.length>200)throw Error('Carta release exceeds its sheet budget');
    return rows.map(row=>CartaSheetSchema.parse({...row.metadata,legend:row.legend,originals:row.originals,tiles:row.tiles,footprint:row.footprint}));
  }
  async artifact(revision:string,digest:string){
    const row=(await this.pool.query<{artifact:unknown}>(`SELECT a.artifact FROM rockdev.lneg_carta_releases r
      JOIN rockdev.lneg_carta_sheets s ON s.release_id=r.id CROSS JOIN LATERAL (
        SELECT v->'artifact' artifact FROM jsonb_array_elements(s.originals) v
        UNION ALL SELECT v->'swatch' FROM jsonb_array_elements(s.legend) v WHERE v->'swatch'<>'null'
        UNION ALL SELECT s.tiles->'artifact' WHERE s.tiles IS NOT NULL
        UNION ALL SELECT r.manifest->'review'->'report' WHERE r.manifest ? 'review'
      ) a WHERE r.revision=$1 AND a.artifact->>'sha256'=$2 LIMIT 1`,[revision,digest])).rows[0];
    if(!row)discoveryFail('carta_artifact_missing','Artifact is not part of this retained carta release');
    const artifact=DiscoveryArtifactSchema.parse(row.artifact),path=await this.store.path(artifact);
    return {artifact,stream:createReadStream(path)};
  }
}

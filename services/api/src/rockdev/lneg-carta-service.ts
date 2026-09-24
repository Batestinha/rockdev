import {createReadStream} from 'node:fs';
import {LocalCartaResponseSchema,CartaSheetSchema,DiscoveryArtifactSchema,
  type CartaSheet,type DiscoveryArtifact} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {DiscoveryArtifactStore} from './discovery-artifact-store.js';
import {discoveryFail} from './discovery-support.js';

/** Historical reader stays available for already downloaded v6 bundles. */
export async function importCartaRelease(_pool:DatabasePool,_raw:unknown,_actor:string|null,
  _store=new DiscoveryArtifactStore(),_artifactsVerified=false):Promise<{id:string;revision:string;replayed:boolean}>{
  throw Error('Local carta region imports have been retired');
}
export async function activateCartaRelease(_pool:DatabasePool,_id:string,_actor:string|null):Promise<{id:string;revision:string}>{
  throw Error('Local carta geology activation has been retired');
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

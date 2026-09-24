import {OfflineGeologyRegionSchema,OfflineGeologyBindingSchema,canonicalJson,offlineGeologyAssets,
  type GeologyContextUnit,type OfflineGeologyRegion,type DiscoveryArtifact} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import {LocalCartaService} from './lneg-carta-service.js';
import {discoveryDigest} from './discovery-support.js';
import {OfflineLnegRegionSchema,offlineLnegAssets,type OfflineLnegRegion} from '@topomare/rockdev-contracts';
import {lnegCoverage} from './lneg-ogc-coverage.js';
import {LnegLocationService} from './lneg-location-service.js';

export async function freezeOfflineLneg(db:Pick<DatabasePool,'query'>,bounds:OfflineLnegRegion['bounds']){
  const service=new LnegLocationService(db),current=await service.current();
  if(!current)throw Error('No local LNEG raster release is active');
  const release=(await db.query<{manifest_sha256:string}>(`SELECT manifest_sha256 FROM rockdev.lneg_raster_releases WHERE id=$1`,[current.id])).rows[0]!;
  const coverage=await Promise.all(([50000,200000,1000000] as const).map(scale=>lnegCoverage.forBounds(bounds,scale)));
  const features=coverage.flatMap(value=>value.features.map(f=>({unit:f.unit,geometry:f.geometry})));
  const summaries=[];
  for(let page=1;page<=4;page++){
    const response=await service.legends({...bounds,page});summaries.push(...response.maps);
    if(summaries.length>=response.total)break;
  }
  if(summaries.length>64)throw Error('Choose a smaller extent with at most 64 local geology maps');
  const maps=[];
  for(const summary of summaries){const response=await service.map(summary.id,summary.revision);
    if(!response.map.rights.offlineAllowed)throw Error(`${summary.title} cannot be included in an offline bundle`);
    maps.push(response.map);
  }
  const packet=OfflineLnegRegionSchema.parse({schemaVersion:2,contract:'topomare.rockdev.offline-geology.v2',
    revision:current.revision,releaseId:current.id,manifestSha256:release.manifest_sha256,bounds,
    observedAt:coverage[0]!.observedAt,features,maps});
  const contextBytes=Buffer.byteLength(canonicalJson(packet));
  if(contextBytes>32*1024**2)throw Error('Choose a smaller extent to retain complete OGC geology boundaries');
  const binding=OfflineGeologyBindingSchema.parse({revision:packet.revision,releaseId:packet.releaseId,
    manifestSha256:packet.manifestSha256,contextSha256:discoveryDigest(packet),contextBytes,assets:offlineLnegAssets(packet)});
  return {packet,binding};
}

function text(properties:Record<string,unknown>|undefined,key:string):string|null{
  const value=Object.entries(properties??{}).find(([name])=>name===key||name.endsWith(`.${key}`))?.[1];
  return typeof value==='string'&&value.trim()?value.trim().slice(0,4000):null;
}
export async function freezeOfflineGeology(db:Pick<DatabasePool,'query'>,bounds:OfflineGeologyRegion['bounds']){
  const envelope=[bounds.west,bounds.south,bounds.east,bounds.north],local=new LocalCartaService(db),current=await local.current();
  const sources=(await db.query<{id:string;sha256:string}>(`SELECT snapshot_id id,source_sha256 sha256 FROM rockdev.geology_snapshots WHERE active AND NOT metadata ? 'localCartaReleaseId' ORDER BY snapshot_id LIMIT 33`)).rows;
  if(sources.length>32)throw Error('Offline geology exceeds its source snapshot budget');
  const verified=(await db.query(`SELECT u.unit_id,s.source_id,s.source_sha256,(s.metadata->>'scaleDenominator')::int scale,
    u.properties,ST_AsGeoJSON(u.geometry,9)::jsonb geometry FROM rockdev.geology_units u JOIN rockdev.geology_snapshots s USING(snapshot_id)
    WHERE s.snapshot_id=ANY($1) AND (s.metadata->>'scaleDenominator')~'^[0-9]+$' AND ST_Intersects(u.geometry,ST_MakeEnvelope($2,$3,$4,$5,4326))
    ORDER BY s.snapshot_id,u.unit_id LIMIT 2001`,[sources.map(s=>s.id),...envelope])).rows;
  const units:OfflineGeologyRegion['units']=verified.map(r=>({geometry:r.geometry,unit:{unitId:r.unit_id,
    name:text(r.properties.normalized,'unitName')??text(r.properties.original,'featureName')??r.unit_id,
    lithology:text(r.properties.normalized,'representativeLithology')??text(r.properties.original,'representativeLithology_label'),
    age:text(r.properties.original,'representativeAge_label')??text(r.properties.original,'series'),scaleDenominator:r.scale,
    sourceId:r.source_id,sourceSha256:r.source_sha256,boundary:false,interpretation:'VERIFIED',uncertaintyMetres:Math.max(25,r.scale/2000)}}));
  const sheets=[];
  if(current){
    const codes=(await db.query<{code:string}>(`SELECT code FROM rockdev.lneg_carta_sheets WHERE release_id=$1
      AND ST_Intersects(coalesce(geometry,index_geometry),ST_MakeEnvelope($2,$3,$4,$5,4326)) ORDER BY code LIMIT 33`,[current.id,...envelope])).rows;
    if(codes.length>32)throw Error('Choose a smaller offline geology extent');
    for(const row of codes)sheets.push((await local.sheet(row.code,current.revision))!.sheet);
    const printed=(await db.query<{geometry:OfflineGeologyRegion['units'][number]['geometry'];unit:GeologyContextUnit}>(`SELECT ST_AsGeoJSON(g.geometry,9)::jsonb geometry,
      jsonb_build_object('unitId',g.code||':'||g.id,'name',g.properties->>'name','lithology',g.properties->'lithology','age',g.properties->'age',
        'scaleDenominator',50000,'sourceId','local-carta:'||g.code,'sourceSha256',g.properties->>'sourceSha256','boundary',false,
        'interpretation',g.confidence,'sheetCode',g.code,'legendSymbol',g.symbol_id,'uncertaintyMetres',g.uncertainty_metres,'releaseId',g.release_id) unit
      FROM rockdev.lneg_carta_regions g WHERE release_id=$1 AND ST_Intersects(g.geometry,ST_MakeEnvelope($2,$3,$4,$5,4326))
      ORDER BY g.code,g.id LIMIT 2001`,[current.id,...envelope])).rows;
    units.push(...printed);
  }
  const packet=OfflineGeologyRegionSchema.parse({schemaVersion:1,contract:'topomare.rockdev.offline-geology.v1',
    revision:current?.revision??'0',releaseId:current?.id??null,manifestSha256:current?.manifest_sha256??null,bounds,units,sheets,sourceSnapshots:sources});
  const contextBytes=Buffer.byteLength(canonicalJson(packet));
  if(contextBytes>32*1024**2)throw Error('Choose a smaller extent to retain complete offline geology boundaries');
  const binding=OfflineGeologyBindingSchema.parse({revision:packet.revision,releaseId:packet.releaseId,manifestSha256:packet.manifestSha256,
    contextSha256:discoveryDigest(packet),contextBytes,assets:offlineGeologyAssets(packet)});
  return {packet,binding};
}

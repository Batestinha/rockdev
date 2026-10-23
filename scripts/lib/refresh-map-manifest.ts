import {createHash,randomUUID} from 'node:crypto';
import {canonicalJson,RockdevGeospatialDeploymentV6Schema,RockdevGeospatialDeploymentV7Schema,
  RockdevMapCatalogV5Schema,RockdevMapCatalogV6Schema} from '@topomare/rockdev-contracts';
import {RockdevGeospatialDeploymentManifestSchema} from '../publish-geospatial-map-data.js';
import {reviseOrthophotoMosaicSources} from './orthophoto-mosaic-binding.js';
const sha=(v:unknown)=>createHash('sha256').update(canonicalJson(v)).digest('hex');
/** Replace one hosted binding; unrelated layers, evidence and pinned filenames survive. */
export function replaceRefreshArchive(input:{previous:unknown;base?:unknown;sourceId:'portugal-vector'|'portugal-trails';
  archive:{fileName:string;sha256:string;byteSize:number};sourceVersion:string;sourceSnapshot?:string;at:string;receipt:Record<string,unknown>}){
  const previous=RockdevGeospatialDeploymentManifestSchema.parse(input.previous),base=RockdevGeospatialDeploymentManifestSchema.parse(input.base??input.previous);
  if(previous.schemaVersion!==6&&previous.schemaVersion!==7)throw Error('A current outdoor-aware map manifest is required');
  const source=previous.catalog.sources.find(s=>s.sourceId===input.sourceId);
  if(!source||!('archiveUrl' in source))throw Error('Refresh binding is missing');
  const artifact={artifactId:input.sourceId+':'+input.archive.sha256,sourceId:input.sourceId,
    fileName:input.archive.fileName,sha256:input.archive.sha256,byteSize:input.archive.byteSize,
    acquisitionUrl:previous.publicMapOrigin+'/acquisition/'+input.archive.fileName};
  const version='refresh-'+sha({previous:previous.catalog.catalogVersion,archive:input.archive,receipt:input.receipt}).slice(0,32);
  const replacement={...source,sourceVersion:input.sourceVersion,archiveUrl:previous.publicMapOrigin+'/maps/'+input.archive.fileName,
    archiveSha256:input.archive.sha256,archiveByteSize:input.archive.byteSize,
    ...(input.sourceSnapshot?{sourceSnapshot:input.sourceSnapshot}:{}),rights:{...source.rights,reviewedAt:input.at,basisSha256:sha(input.receipt)}};
  const current=previous.schemaVersion===7;
  // Coverage entries share the same hosted bytes as the display source. Keep
  // those references on the replacement so the retired archive cannot remain
  // an unbound, accidentally live coverage source.
  const matches=(archive:{archiveUrl:string;archiveSha256:string;archiveByteSize:number})=>archive.archiveUrl===source.archiveUrl&&archive.archiveSha256===source.archiveSha256&&archive.archiveByteSize===source.archiveByteSize;
  const catalog=(current?RockdevMapCatalogV6Schema:RockdevMapCatalogV5Schema).parse({...previous.catalog,catalogVersion:version,generatedAt:input.at,
    coverage:previous.catalog.coverage.map(c=>c.hosted.some(matches)?{...c,sourceVersion:input.sourceVersion,hosted:c.hosted.map(a=>matches(a)?{...a,
      archiveUrl:replacement.archiveUrl,archiveSha256:replacement.archiveSha256,archiveByteSize:replacement.archiveByteSize}:a)}:c),
    sources:reviseOrthophotoMosaicSources(previous.catalog,version).map(s=>s.sourceId===input.sourceId?replacement:s)});
  return (current?RockdevGeospatialDeploymentV7Schema:RockdevGeospatialDeploymentV6Schema).parse({...previous,
    deploymentId:randomUUID(),generatedAt:input.at,previousCatalogVersion:base.catalog.catalogVersion,previousManifestSha256:sha(base),catalog,
    artifacts:[...previous.artifacts.filter(a=>a.sourceId!==input.sourceId),artifact],
    retiredArtifacts:[...previous.retiredArtifacts,...previous.artifacts.filter(a=>a.sourceId===input.sourceId)],
    changedArtifactIds:[...new Set([...(input.base?previous.changedArtifactIds:[]),artifact.artifactId])],
    changedCatalogIds:[...new Set([...(input.base?previous.changedCatalogIds:[]),input.sourceId,...catalog.sources.filter(s=>s.kind==='XYZ_RASTER'&&'mosaic' in s&&s.mosaic).map(s=>s.sourceId)])],
    nationalDerivations:[...previous.nationalDerivations,...(input.sourceId==='portugal-trails'?[{kind:'NATIONAL_TRAILS',receipt:input.receipt,
      receiptSha256:sha(input.receipt),outputs:[{artifactId:artifact.artifactId,sha256:artifact.sha256}]}]:[])],
  });
}

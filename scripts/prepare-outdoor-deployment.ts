/** Assemble immutable display/navigation metadata without activating a release. */
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {canonicalJson,IsoDateTimeSchema,Sha256Schema,NavigationDatasetSchema,OutdoorVectorSourceV1Schema,
  RockdevMapCatalogV5Schema,RockdevGeospatialDeploymentV6Schema} from '@topomare/rockdev-contracts';
import {RockdevGeospatialDeploymentManifestSchema} from './publish-geospatial-map-data.js';
import {reviseOrthophotoMosaicSources} from './lib/orthophoto-mosaic-binding.js';

const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const bytes=z.number().int().nonnegative().safe();
export const OutdoorBuildReceiptSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.outdoor-display-build.v1'),
  source:z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.outdoor-extraction.v1'),
    sourceSha256:Sha256Schema,sourceByteSize:bytes.positive().max(1024**3),snapshotAt:IsoDateTimeSchema,
    featureSha256:Sha256Schema,featureByteSize:bytes.positive().max(12*1024**3),implementationSha256:Sha256Schema,
    sourceUrl:z.string().url(),license:z.literal('ODbL-1.0'),attribution:z.string(),counts:z.record(bytes)}).strict(),
  classification:z.object({features:bytes.positive(),counts:z.record(bytes),byteSize:bytes.positive().max(12*1024**3)}).strict(),
  archive:z.object({fileName:z.string().regex(/^outdoor-[a-f0-9]{64}\.pmtiles$/u),sha256:Sha256Schema,byteSize:bytes.positive().max(4*1024**3)}).strict(),
  minimumZoom:z.literal(6),maximumZoom:z.literal(16),featureDropping:z.literal(false),implementationSha256:Sha256Schema,
  classifierSha256:Sha256Schema,labelPointSha256:Sha256Schema,
  tippecanoe:z.object({version:z.literal('2.79.0'),sourceCommit:z.literal('68ab8dcc229f95b8b25877697d5e8d66783af503'),binarySha256:Sha256Schema}).strict(),
}).strict().refine(r=>r.archive.fileName==='outdoor-'+r.archive.sha256+'.pmtiles');
export const NavigationBuildReceiptSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.navigation-build.v1'),
  dataset:NavigationDatasetSchema,osmSha256:Sha256Schema,nativeConfigSha256:Sha256Schema,implementationSha256:Sha256Schema,
  selection:z.literal('COMPLETE_GRAPH_ALL_HIERARCHY_LEVELS')}).strict();

export function prepareOutdoorDeployment(input:{previous:unknown;outdoorReceipt:unknown;navigationReceipt:unknown;
  generatedAt:string;deploymentId:string;environment:'STAGING'|'PRODUCTION'}){
  const previous=RockdevGeospatialDeploymentManifestSchema.parse(input.previous);
  if(previous.schemaVersion===6)throw Error('This initial publication cannot replace an existing outdoor release');
  const outdoor=OutdoorBuildReceiptSchema.parse(input.outdoorReceipt),navigation=NavigationBuildReceiptSchema.parse(input.navigationReceipt);
  if(outdoor.source.sourceSha256!==navigation.osmSha256||outdoor.source.snapshotAt!==navigation.dataset.osmTimestamp)
    throw Error('Display and routing receipts must identify the reviewed OSM snapshot separately');
  const origin=previous.publicMapOrigin,sourceId='portugal-outdoor-detail',navigationId='navigation:'+navigation.dataset.datasetId;
  if(previous.catalog.sources.some(s=>s.sourceId===sourceId))throw Error('Outdoor source identity already exists');
  const artifacts=[{artifactId:sourceId,sourceId,...outdoor.archive,acquisitionUrl:origin+'/acquisition/'+outdoor.archive.fileName},
    {artifactId:navigationId,sourceId:navigationId,fileName:'navigation-'+navigation.dataset.bundle.sha256+'.nav',
      sha256:navigation.dataset.bundle.sha256,byteSize:navigation.dataset.bundle.byteSize,
      acquisitionUrl:origin+'/acquisition/navigation-'+navigation.dataset.bundle.sha256+'.nav'}];
  const source=OutdoorVectorSourceV1Schema.parse({sourceId,sourceVersion:'outdoor-'+outdoor.archive.sha256.slice(0,32),
    kind:'VECTOR_PMTILES',role:'VECTOR_BASEMAP',vectorSchema:'ROCKDEV_OUTDOOR_V1',outdoorContract:'topomare.rockdev.outdoor-vector.v1',
    title:'Portugal · outdoor detail',coverage:previous.catalog.territory,defaultPriority:90,minimumZoom:6,maximumZoom:16,
    osmTimestamp:outdoor.source.snapshotAt,archiveUrl:origin+'/maps/'+outdoor.archive.fileName,
    archiveSha256:outdoor.archive.sha256,archiveByteSize:outdoor.archive.byteSize,
    attribution:{text:'© OpenStreetMap contributors · original Rockdev outdoor style',url:'https://www.openstreetmap.org/copyright'},
    rights:{viewAllowed:true,offlineAllowed:true,analysisAllowed:false,redistributionAllowed:true,
      licenseUrl:'https://opendatacommons.org/licenses/odbl/1-0/',reviewedAt:input.generatedAt,
      basisSha256:sha(canonicalJson({sourceSha256:outdoor.source.sourceSha256,license:'ODbL-1.0',purpose:'DISPLAY'})),useRestrictions:[]}});
  const catalogVersion='outdoor-nav-'+sha(canonicalJson({previous:previous.catalog.catalogVersion,
    outdoor:sha(canonicalJson(outdoor)),navigation:sha(canonicalJson(navigation))})).slice(0,32);
  const catalog=RockdevMapCatalogV5Schema.parse({...previous.catalog,schemaVersion:5,contract:'topomare.rockdev.map-catalog.v5',
    catalogVersion,generatedAt:input.generatedAt,trailRoutingGraph:undefined,navigationEnabled:true,navigationDatasets:[navigation.dataset],
    sources:[...reviseOrthophotoMosaicSources(previous.catalog,catalogVersion),source]});
  return RockdevGeospatialDeploymentV6Schema.parse({...previous,schemaVersion:6,contract:'topomare.rockdev.geospatial-deployment.v6',
    deploymentId:input.deploymentId,generatedAt:input.generatedAt,environment:input.environment,
    previousCatalogVersion:previous.catalog.catalogVersion,previousManifestSha256:sha(canonicalJson(previous)),catalog,
    retiredArtifacts:previous.schemaVersion===5?previous.retiredArtifacts:[],artifacts:[...previous.artifacts,...artifacts],
    changedArtifactIds:artifacts.map(a=>a.artifactId),changedCatalogIds:[sourceId,navigationId,
      ...previous.catalog.sources.filter(s=>s.kind==='XYZ_RASTER'&&'mosaic' in s&&s.mosaic).map(s=>s.sourceId)],
    nationalDerivations:[...previous.nationalDerivations,
      {kind:'OUTDOOR_DISPLAY',receiptSha256:sha(canonicalJson(outdoor)),receipt:outdoor,outputs:[{artifactId:sourceId,sha256:outdoor.archive.sha256}]},
      {kind:'VALHALLA_NAVIGATION',receiptSha256:sha(canonicalJson(navigation)),receipt:navigation,outputs:[{artifactId:navigationId,sha256:navigation.dataset.bundle.sha256}]}]});
}

async function bounded(path:string,maximum:number){
  if(resolve(path)!==path)throw Error('Absolute normalized input paths are required');
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await file.stat();if(!before.isFile()||before.size<1||before.size>maximum)throw Error('Unbounded deployment input');
    const value=await file.readFile(),after=await file.stat();if(before.size!==value.length||before.mtimeMs!==after.mtimeMs)throw Error('Deployment input changed');return value;
  }finally{await file.close();}
}
async function verifyArchive(root:string,name:string,byteSize:number,expected:string){
  if(resolve(root)!==root)throw Error('Absolute artifact directory required');
  const file=await open(join(root,name),constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await file.stat();if(!before.isFile()||before.size!==byteSize)throw Error('Archive size differs from receipt');
    const hash=createHash('sha256');for await(const chunk of file.createReadStream({autoClose:false}))hash.update(chunk);
    const after=await file.stat();if(hash.digest('hex')!==expected||before.mtimeMs!==after.mtimeMs||before.size!==after.size)throw Error('Archive differs from immutable receipt');
  }finally{await file.close();}
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [previousPath,outdoorRoot,navigationRoot,output]=process.argv.slice(2);
  if(!previousPath||!outdoorRoot||!navigationRoot||!output||process.argv.length!==6)
    throw Error('usage: prepare-outdoor-deployment.ts /previous.json /outdoor-artifacts /navigation-artifacts /new-manifest.json');
  const outdoor=OutdoorBuildReceiptSchema.parse(JSON.parse((await bounded(join(outdoorRoot,'outdoor-receipt.json'),1024**2)).toString()));
  const navigation=NavigationBuildReceiptSchema.parse(JSON.parse((await bounded(join(navigationRoot,'navigation-receipt.json'),2*1024**2)).toString()));
  for(const [expected,path] of [[outdoor.implementationSha256,'./build-outdoor-display.ts'],[outdoor.classifierSha256,'../packages/contracts/src/outdoor-features.ts'],
    [outdoor.labelPointSha256,'./lib/outdoor-label-point.ts'],[navigation.implementationSha256,'./build-navigation-bundle.ts']] as const)
    if(expected!==sha(await readFile(new URL(path,import.meta.url))))throw Error('Build receipt differs from the reviewed implementation: '+path);
  await verifyArchive(outdoorRoot,outdoor.archive.fileName,outdoor.archive.byteSize,outdoor.archive.sha256);
  await verifyArchive(navigationRoot,'navigation-'+navigation.dataset.bundle.sha256+'.nav',navigation.dataset.bundle.byteSize,navigation.dataset.bundle.sha256);
  const manifest=prepareOutdoorDeployment({previous:JSON.parse((await bounded(previousPath,8*1024**2)).toString()),outdoorReceipt:outdoor,
    navigationReceipt:navigation,generatedAt:new Date().toISOString(),deploymentId:randomUUID(),environment:'PRODUCTION'});
  if(resolve(output)!==output)throw Error('Absolute immutable output path required');
  const file=await open(output,'wx',0o600);try{await file.writeFile(canonicalJson(manifest)+'\n');await file.sync();}finally{await file.close();}
  console.log(JSON.stringify({manifest:output,catalogVersion:manifest.catalog.catalogVersion,activated:false}));
}

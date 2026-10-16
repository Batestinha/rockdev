/** Assemble immutable display/navigation metadata without activating a release. */
import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {canonicalJson,IsoDateTimeSchema,Sha256Schema,NavigationDatasetSchema,OutdoorVectorSourceV1Schema,
  RockdevMapCatalogV5Schema,RockdevGeospatialDeploymentV6Schema,RockdevMapCatalogV6Schema,RockdevGeospatialDeploymentV7Schema} from '@topomare/rockdev-contracts';
import {RockdevGeospatialDeploymentManifestSchema} from './publish-geospatial-map-data.js';
import {reviseOrthophotoMosaicSources} from './lib/orthophoto-mosaic-binding.js';
import {OSM_LABEL_POLICY_VERSION} from '../packages/contracts/src/osm-label-policy.js';

const sha=(value:string|Uint8Array)=>createHash('sha256').update(value).digest('hex');
const bytes=z.number().int().nonnegative().safe();
export const OutdoorBuildReceiptSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.outdoor-display-build.v1'),
  source:z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.outdoor-extraction.v1'),
    sourceSha256:Sha256Schema,sourceByteSize:bytes.positive().max(1024**3),snapshotAt:IsoDateTimeSchema,
    featureSha256:Sha256Schema,featureByteSize:bytes.positive().max(12*1024**3),implementationSha256:Sha256Schema,
    sourceUrl:z.string().url(),license:z.literal('ODbL-1.0'),attribution:z.string(),counts:z.record(bytes)}).strict(),
  classification:z.object({features:bytes.positive(),counts:z.record(bytes),byteSize:bytes.positive().max(12*1024**3)}).strict(),
  archive:z.object({fileName:z.string().regex(/^outdoor-[a-f0-9]{64}\.pmtiles$/u),sha256:Sha256Schema,byteSize:bytes.positive().max(4*1024**3)}).strict(),
  minimumZoom:z.union([z.literal(0),z.literal(6)]),maximumZoom:z.literal(16),featureDropping:z.literal(false),implementationSha256:Sha256Schema,
  classifierSha256:Sha256Schema,labelPointSha256:Sha256Schema,labelSchema:z.literal('topomare.rockdev.osm-labels.v1').optional(),labelReference:Sha256Schema.or(z.string().regex(/^[a-f0-9]{40}$/u)).optional(),labelPolicySha256:Sha256Schema.optional(),
  labelPolicyVersion:z.number().int().min(1).max(OSM_LABEL_POLICY_VERSION).optional(),
  tippecanoe:z.object({version:z.literal('2.79.0'),sourceCommit:z.literal('68ab8dcc229f95b8b25877697d5e8d66783af503'),binarySha256:Sha256Schema}).strict(),
}).strict().refine(r=>r.archive.fileName==='outdoor-'+r.archive.sha256+'.pmtiles');
export const NavigationBuildReceiptSchema=z.object({schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.navigation-build.v1'),
  dataset:NavigationDatasetSchema,osmSha256:Sha256Schema,nativeConfigSha256:Sha256Schema,implementationSha256:Sha256Schema,
  selection:z.literal('COMPLETE_GRAPH_ALL_HIERARCHY_LEVELS')}).strict();

export function prepareOutdoorDeployment(input:{previous:unknown;outdoorReceipt:unknown;navigationReceipt?:unknown;
  generatedAt:string;deploymentId:string;environment:'STAGING'|'PRODUCTION'}){
  const previous=RockdevGeospatialDeploymentManifestSchema.parse(input.previous);

  const activeDatasets='navigationDatasets' in previous.catalog?previous.catalog.navigationDatasets:[];
  const retainedNavigation=[...previous.nationalDerivations].reverse().find(d=>d.kind==='VALHALLA_NAVIGATION'&&
    activeDatasets?.some(dataset=>canonicalJson(d.receipt.dataset??null)===canonicalJson(dataset)))?.receipt;
  const outdoor=OutdoorBuildReceiptSchema.parse(input.outdoorReceipt),navigation=NavigationBuildReceiptSchema.parse(input.navigationReceipt??retainedNavigation);
  if(outdoor.source.sourceSha256!==navigation.osmSha256||outdoor.source.snapshotAt!==navigation.dataset.osmTimestamp)
    throw Error('Display and routing receipts must identify the reviewed OSM snapshot separately');
  const origin=previous.publicMapOrigin,sourceId='portugal-outdoor-detail',navigationId='navigation:'+navigation.dataset.datasetId;
  const replacing=previous.catalog.sources.some(s=>s.sourceId===sourceId);
  if(replacing&&previous.schemaVersion<6)throw Error('Existing outdoor data needs a compatible deployment reader');
  const replacingNavigation=!activeDatasets?.some(dataset=>canonicalJson(dataset)===canonicalJson(navigation.dataset));
  const displayArtifactId=replacing?`${sourceId}:${outdoor.archive.sha256}`:sourceId;
  const artifacts=[{artifactId:displayArtifactId,sourceId,...outdoor.archive,acquisitionUrl:origin+'/acquisition/'+outdoor.archive.fileName},...(replacingNavigation?[
    {artifactId:navigationId,sourceId:navigationId,fileName:'navigation-'+navigation.dataset.bundle.sha256+'.nav',
      sha256:navigation.dataset.bundle.sha256,byteSize:navigation.dataset.bundle.byteSize,
      acquisitionUrl:origin+'/acquisition/navigation-'+navigation.dataset.bundle.sha256+'.nav'}]:[])];
  const source=OutdoorVectorSourceV1Schema.parse({sourceId,sourceVersion:'outdoor-'+outdoor.archive.sha256.slice(0,32),
    kind:'VECTOR_PMTILES',role:'VECTOR_BASEMAP',vectorSchema:'ROCKDEV_OUTDOOR_V1',outdoorContract:'topomare.rockdev.outdoor-vector.v1',
    ...(outdoor.labelSchema?{labelSchema:outdoor.labelSchema}:{}),
    title:'Portugal · outdoor detail',coverage:previous.catalog.territory,defaultPriority:90,minimumZoom:outdoor.minimumZoom,maximumZoom:outdoor.maximumZoom,
    osmTimestamp:outdoor.source.snapshotAt,archiveUrl:origin+'/maps/'+outdoor.archive.fileName,
    archiveSha256:outdoor.archive.sha256,archiveByteSize:outdoor.archive.byteSize,
    attribution:{text:'© OpenStreetMap contributors · original Rockdev outdoor style',url:'https://www.openstreetmap.org/copyright'},
    rights:{viewAllowed:true,offlineAllowed:true,analysisAllowed:false,redistributionAllowed:true,
      licenseUrl:'https://opendatacommons.org/licenses/odbl/1-0/',reviewedAt:input.generatedAt,
      basisSha256:sha(canonicalJson({sourceSha256:outdoor.source.sourceSha256,license:'ODbL-1.0',purpose:'DISPLAY'})),useRestrictions:[]}});
  const catalogVersion='outdoor-nav-'+sha(canonicalJson({previous:previous.catalog.catalogVersion,
    outdoor:sha(canonicalJson(outdoor)),navigation:sha(canonicalJson(navigation))})).slice(0,32);
  const current=previous.schemaVersion===7;
  const catalog=(current?RockdevMapCatalogV6Schema:RockdevMapCatalogV5Schema).parse({...previous.catalog,
    schemaVersion:current?6:5,contract:current?'topomare.rockdev.map-catalog.v6':'topomare.rockdev.map-catalog.v5',
    catalogVersion,generatedAt:input.generatedAt,trailRoutingGraph:undefined,navigationEnabled:true,navigationDatasets:[navigation.dataset],
    sources:[...reviseOrthophotoMosaicSources(previous.catalog,catalogVersion).filter(item=>item.sourceId!==sourceId),source]});
  const retired=(item:{sourceId:string})=>item.sourceId===sourceId||replacingNavigation&&activeDatasets?.some(dataset=>item.sourceId==='navigation:'+dataset.datasetId);
  return (current?RockdevGeospatialDeploymentV7Schema:RockdevGeospatialDeploymentV6Schema).parse({...previous,
    schemaVersion:current?7:6,contract:current?'topomare.rockdev.geospatial-deployment.v7':'topomare.rockdev.geospatial-deployment.v6',
    deploymentId:input.deploymentId,generatedAt:input.generatedAt,environment:input.environment,
    previousCatalogVersion:previous.catalog.catalogVersion,previousManifestSha256:sha(canonicalJson(previous)),catalog,
    retiredArtifacts:[...('retiredArtifacts' in previous?previous.retiredArtifacts:[]),...previous.artifacts.filter(retired)],artifacts:[...previous.artifacts.filter(item=>!retired(item)),...artifacts],
    changedArtifactIds:artifacts.map(a=>a.artifactId),changedCatalogIds:[sourceId,...(replacingNavigation?[navigationId]:[]),
      ...previous.catalog.sources.filter(s=>s.kind==='XYZ_RASTER'&&'mosaic' in s&&s.mosaic).map(s=>s.sourceId)],
    nationalDerivations:[...previous.nationalDerivations,
      {kind:'OUTDOOR_DISPLAY',receiptSha256:sha(canonicalJson(outdoor)),receipt:outdoor,outputs:[{artifactId:displayArtifactId,sha256:outdoor.archive.sha256}]},
      ...(replacingNavigation?[{kind:'VALHALLA_NAVIGATION',receiptSha256:sha(canonicalJson(navigation)),receipt:navigation,outputs:[{artifactId:navigationId,sha256:navigation.dataset.bundle.sha256}]}]:[])]});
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
  const displayOnly=process.argv[2]==='--display-only';
  const [previousPath,outdoorRoot,third,fourth]=process.argv.slice(displayOnly?3:2);
  const navigationRoot=displayOnly?undefined:third,output=displayOnly?third:fourth;
  if(!previousPath||!outdoorRoot||(!displayOnly&&!navigationRoot)||!output||process.argv.length!==6)
    throw Error('usage: prepare-outdoor-deployment.ts [/previous.json /outdoor-artifacts /navigation-artifacts /new-manifest.json] or [--display-only /previous.json /outdoor-artifacts /new-manifest.json]');
  const previous=RockdevGeospatialDeploymentManifestSchema.parse(JSON.parse((await bounded(previousPath,8*1024**2)).toString()));
  const outdoor=OutdoorBuildReceiptSchema.parse(JSON.parse((await bounded(join(outdoorRoot,'outdoor-receipt.json'),1024**2)).toString()));
  const navigation=navigationRoot?NavigationBuildReceiptSchema.parse(JSON.parse((await bounded(join(navigationRoot,'navigation-receipt.json'),2*1024**2)).toString())):undefined;
  for(const [expected,path] of [[outdoor.implementationSha256,'./build-outdoor-display.ts'],[outdoor.classifierSha256,'../packages/contracts/src/outdoor-features.ts'],
    [outdoor.labelPointSha256,'./lib/outdoor-label-point.ts'],...(outdoor.labelPolicySha256?[[outdoor.labelPolicySha256,'../packages/contracts/src/osm-label-policy.ts'] as const]:[]),...(navigation?[[navigation.implementationSha256,'./build-navigation-bundle.ts'] as const]:[])] as const)
    if(expected!==sha(await readFile(new URL(path,import.meta.url))))throw Error('Build receipt differs from the reviewed implementation: '+path);
  await verifyArchive(outdoorRoot,outdoor.archive.fileName,outdoor.archive.byteSize,outdoor.archive.sha256);
  if(navigationRoot&&navigation)await verifyArchive(navigationRoot,'navigation-'+navigation.dataset.bundle.sha256+'.nav',navigation.dataset.bundle.byteSize,navigation.dataset.bundle.sha256);
  const manifest=prepareOutdoorDeployment({previous,outdoorReceipt:outdoor,
    ...(navigation?{navigationReceipt:navigation}:{}),generatedAt:new Date().toISOString(),deploymentId:randomUUID(),environment:'PRODUCTION'});
  if(resolve(output)!==output)throw Error('Absolute immutable output path required');
  const file=await open(output,'wx',0o600);try{await file.writeFile(canonicalJson(manifest)+'\n');await file.sync();}finally{await file.close();}
  console.log(JSON.stringify({manifest:output,catalogVersion:manifest.catalog.catalogVersion,activated:false}));
}

import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {canonicalJson,IsoDateTimeSchema,rectangle,RockdevCoverageV4Schema,RockdevMapCatalogV4Schema,
  RockdevGeospatialDeploymentV4Schema,RockdevGeospatialDeploymentV5Schema,Sha256Schema,UuidSchema} from '@topomare/rockdev-contracts';
import {readGeospatialDeploymentManifest,RockdevGeospatialDeploymentManifestSchema} from './publish-geospatial-map-data.js';
import {reviewedOrthophotoFallbacks} from './lib/reviewed-orthophoto-fallbacks.js';

export const MAINLAND_TERRAIN_ID='dgt-mainland-topographic-terrain',MAINLAND_CONTOURS_ID='dgt-mainland-topographic-contours';
const sourceSha='c33bf1071e88aa91094ad0aa796503e88179adfd13fb951bed63be9c16cb848b';
const algorithm='DGT_MDT10_MAINLAND_DISPLAY_V1';
const officialTerrain='https://www.dgterritorio.gov.pt/atividades/cartografia/cartografia-topografica/modelos-digitais';
const officialOrthophotos='https://www.dgterritorio.gov.pt/atividades/cartografia/cartografia-topografica/ortofotos/ortofotos-digitais';
const sha=(bytes:Uint8Array|string)=>createHash('sha256').update(bytes).digest('hex');
const bytes=z.number().int().nonnegative().safe();
export const MainlandTopographicReceiptSchema=z.object({
  schemaVersion:z.literal(1),contract:z.literal('topomare.rockdev.mainland-topographic-receipt.v1'),algorithm:z.literal(algorithm),
  builderImageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),builderScriptSha256:Sha256Schema,
  source:z.object({path:z.string().min(1).max(4096),sha256:z.literal(sourceSha),byteSize:z.literal(3722518665)}).strict(),
  sourceQuality:z.object({policy:z.object({minimumHeightMetres:z.literal(-200),maximumHeightMetres:z.literal(2500),haloPixels:z.literal(5),
    maximumMaskedPixels:z.literal(100000),maximumMaskedPartsPerMillion:z.literal(100)}).strict(),
    sourcePixels:bytes.positive(),validSourcePixels:bytes.positive(),outlierPixels:bytes,maskedPixels:bytes.max(100000)}).strict(),
  coverage:z.tuple([z.literal(-9.6),z.literal(36.9),z.literal(-6.1),z.literal(42.2)]),
  terrainZooms:z.tuple([z.literal(0),z.literal(14)]),terrainPurpose:z.literal('VISUALIZATION'),
  contourIntervals:z.tuple([
    z.object({minimumZoom:z.literal(8),metres:z.literal(100)}).strict(),
    z.object({minimumZoom:z.literal(11),metres:z.literal(50)}).strict(),
    z.object({minimumZoom:z.literal(13),metres:z.literal(10)}).strict(),
  ]),terrainTileCount:bytes.positive().max(200000),contourFeatureCount:bytes.positive().max(20000000),
  outputs:z.array(z.object({fileName:z.enum(['terrain.pmtiles','contours.pmtiles']),sha256:Sha256Schema,byteSize:bytes.positive().max(32*1024**3)}).strict()).length(2),
  storage:z.object({retainedBytes:bytes.max(100*1000**3),projectedPeakBytes:bytes.max(100*1000**3),reserveBytes:bytes.min(30*1024**3),otherLeaseBytes:bytes,freeBytes:bytes}).strict(),
  taskOwnedResources:z.array(z.string().min(1).max(4096)).min(1).max(128),receiptSha256:Sha256Schema,
}).strict().superRefine((value,context)=>{
  const quality=value.sourceQuality;
  if(quality.validSourcePixels>quality.sourcePixels||quality.outlierPixels>quality.maskedPixels||
    quality.maskedPixels>quality.validSourcePixels||quality.maskedPixels*1000000>quality.validSourcePixels*100)
    context.addIssue({code:'custom',message:'Source quality mask exceeds the reviewed display-only limit'});
  if(new Set(value.outputs.map(output=>output.fileName)).size!==2)context.addIssue({code:'custom',message:'Terrain and contour outputs must be distinct'});
  if(value.storage.freeBytes-value.storage.otherLeaseBytes<value.storage.reserveBytes)
    context.addIssue({code:'custom',message:'Finished terrain does not preserve the storage reserve'});
});

/** Forward-only metadata correction. Never guess quality from a year or URL. */
export function reviewedOrthophotoQuality(catalog:z.infer<typeof RockdevMapCatalogV4Schema>) {
  return catalog.coverage.map(source=>{
    if(source.sourceId!=='dgt-ortofotos-2018-overview')return source;
    if(source.product!=='ORTHOPHOTO'||source.online?.baseUrl!=='https://cartografia.dgterritorio.gov.pt/ortos2018/service'||
      source.online.layers!=='Ortos2018-RGB'||![null,.25].includes(source.resolutionMetres)||
      !['2018-rgb-wms-v1','2018-rgb-wms-gsd25cm-v2'].includes(source.sourceVersion))
      throw Error('The reviewed 2018 RGB source binding changed; review it before publishing');
    return {...source,sourceVersion:'2018-rgb-wms-gsd25cm-v2',resolutionMetres:.25,metadataUrl:officialOrthophotos};
  });
}

export function prepareMainlandTopographicDeployment(input:{previous:unknown;receipt:unknown;expectedBuilderScriptSha256:string;
  generatedAt:string;deploymentId:string;environment:'STAGING'|'PRODUCTION'}) {
  const previous=RockdevGeospatialDeploymentManifestSchema.parse(input.previous),receipt=MainlandTopographicReceiptSchema.parse(input.receipt);
  if(!previous.catalog.sources.some(source=>source.sourceId==='ortofotos'&&source.kind==='XYZ_RASTER'&&'mosaic' in source&&source.mosaic))
    throw Error('A current shared orthophoto mosaic is required before adding topographic maps');
  IsoDateTimeSchema.parse(input.generatedAt);UuidSchema.parse(input.deploymentId);
  const {receiptSha256,...basis}=receipt;
  if(sha(canonicalJson(basis))!==receiptSha256||receipt.builderScriptSha256!==input.expectedBuilderScriptSha256)
    throw Error('Mainland terrain receipt or builder implementation differs');
  const ids=[MAINLAND_TERRAIN_ID,MAINLAND_CONTOURS_ID];
  if(previous.catalog.sources.some(source=>ids.includes(source.sourceId))||previous.artifacts.some(artifact=>ids.includes(artifact.sourceId)))
    throw Error('This initial mainland release must not overwrite a retained topographic release');
  const coverage=rectangle(receipt.coverage),sourceVersion='mdt10m2024-'+receiptSha256.slice(0,24);
  const attribution={text:'Direção-Geral do Território · MDT10m2024 · CC BY 4.0',url:officialTerrain};
  const rights={viewAllowed:true,offlineAllowed:true,analysisAllowed:false,redistributionAllowed:true,
    licenseUrl:'https://creativecommons.org/licenses/by/4.0/',reviewedAt:input.generatedAt,
    basisSha256:sha(canonicalJson({sourceSha,officialTerrain,purpose:'VISUALIZATION',algorithm})),useRestrictions:[]};
  const artifacts=ids.map((sourceId,index)=>{
    const output=receipt.outputs.find(output=>output.fileName===(index===0?'terrain.pmtiles':'contours.pmtiles'))!;
    const fileName=`mainland-${index===0?'terrain':'contours'}-${output.sha256}.pmtiles`;
    return {artifactId:sourceId,sourceId,fileName,sha256:output.sha256,byteSize:output.byteSize,acquisitionUrl:`${previous.publicMapOrigin}/acquisition/${fileName}`};
  });
  const sources=artifacts.map((artifact,index)=>({sourceId:artifact.sourceId,sourceVersion,coverage,defaultPriority:100,
    title:index===0?'Portugal continental · 10 m topographic terrain':'Portugal continental · topographic contours',
    minimumZoom:index===0?0:8,maximumZoom:14,attribution,rights,
    archiveUrl:`${previous.publicMapOrigin}/maps/${artifact.fileName}`,archiveSha256:artifact.sha256,archiveByteSize:artifact.byteSize,
    ...(index===0?{kind:'RASTER_DEM_PMTILES',role:'LIDAR_DEM',encoding:'terrarium',tileSize:256,verticalDatum:'CASCAIS_HEIGHT',terrainModel:'DTM',
      resolutionClass:'RENDER',nativeResolutionMetres:10,terrainPurpose:'VISUALIZATION',displayExaggeration:1,
      derivation:{algorithm,sourceReleaseId:'MDT10m2024_PTcontinente',sourceSha256:sourceSha,receiptSha256}}
      :{kind:'VECTOR_PMTILES',role:'LIDAR_CONTOURS',sourceLayer:'contours'}),
  }));
  const corrected=reviewedOrthophotoQuality(previous.catalog),fallbacks=reviewedOrthophotoFallbacks();
  if(fallbacks.some(fallback=>corrected.some(source=>source.sourceId===fallback.sourceId)))
    throw Error('A reviewed fallback already exists; review its immutable version before publishing');
  const terrainCoverage=RockdevCoverageV4Schema.parse({sourceId:MAINLAND_TERRAIN_ID+':mainland',sourceVersion,title:sources[0]!.title,
    territory:'MAINLAND',product:'DTM',coverage,acquiredAt:null,datePrecision:'UNKNOWN',resolutionMetres:10,horizontalCrs:'EPSG:3763',
    verticalDatum:'CASCAIS_HEIGHT',attribution,rights,metadataUrl:officialTerrain,minimumZoom:0,maximumZoom:14,state:'READY',
    stateReason:'Display-only mainland hillshade. Does not replace analytical terrain or discovery evidence.',detectorEligible:false,
    hosted:[{coverage,archiveUrl:sources[0]!.archiveUrl,archiveSha256:artifacts[0]!.sha256,archiveByteSize:artifacts[0]!.byteSize,minimumZoom:0,maximumZoom:14}]});
  const catalogVersion='mainland-topo-'+sha(canonicalJson({previous:previous.catalog.catalogVersion,receiptSha256,corrected,fallbacks})).slice(0,32);
  const rewrite=(value:unknown):unknown=>typeof value==='string'?value.replace(`/${previous.catalog.catalogVersion}/`,`/${catalogVersion}/`)
    :Array.isArray(value)?value.map(rewrite):value&&typeof value==='object'?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,rewrite(item)])):value;
  const retainedSources=previous.catalog.sources.map(source=>source.sourceId==='ortofotos'?
    {...rewrite(source) as object,sourceVersion:catalogVersion}:source);
  const catalog=RockdevMapCatalogV4Schema.parse({...previous.catalog,catalogVersion,generatedAt:input.generatedAt,
    sources:[...retainedSources,...sources],coverage:[...corrected,...fallbacks,terrainCoverage]});
  const result={...previous,deploymentId:input.deploymentId,environment:input.environment,generatedAt:input.generatedAt,
    previousCatalogVersion:previous.catalog.catalogVersion,catalog,artifacts:[...previous.artifacts,...artifacts],
    changedArtifactIds:[...ids,...(previous.schemaVersion===5?previous.retiredArtifacts.map(artifact=>artifact.artifactId):[])],
    changedCatalogIds:[...ids,'ortofotos'],
    ...(previous.schemaVersion===5?{previousManifestSha256:sha(canonicalJson(previous))}:{}),
    nationalDerivations:[...previous.nationalDerivations,{kind:'MAINLAND_TOPOGRAPHIC_DISPLAY',receiptSha256:sha(canonicalJson(receipt)),receipt,
      outputs:artifacts.map(artifact=>({artifactId:artifact.artifactId,sha256:artifact.sha256}))}],
  };
  return previous.schemaVersion===5?RockdevGeospatialDeploymentV5Schema.parse(result):RockdevGeospatialDeploymentV4Schema.parse(result);
}

async function boundedFile(path:string,maximum:number){
  if(!isAbsolute(path)||resolve(path)!==path)throw Error('Use absolute normalized build input paths');
  const handle=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await handle.stat();if(!before.isFile()||before.size<1||before.size>maximum)throw Error('Unbounded build input');
    const value=await handle.readFile(),after=await handle.stat();
    if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('Build input changed');return value;
  }finally{await handle.close();}
}
async function main(){
  const args=process.argv.slice(2),keys=['--previous-manifest','--terrain-receipt','--artifacts','--output','--environment'];
  if(args.length!==keys.length*2||keys.some((key,index)=>args[index*2]!==key))throw Error('Use '+keys.join(' <value> ')+' <value>');
  const previous=await readGeospatialDeploymentManifest(args[1]!);
  const receipt=MainlandTopographicReceiptSchema.parse(JSON.parse((await boundedFile(args[3]!,262144)).toString('utf8')));
  const artifactRoot=args[5]!;if(!isAbsolute(artifactRoot)||resolve(artifactRoot)!==artifactRoot)throw Error('Explicit artifact directory required');
  for(const output of receipt.outputs){
    const handle=await open(join(artifactRoot,output.fileName),constants.O_RDONLY|constants.O_NOFOLLOW);
    try{const before=await handle.stat();if(!before.isFile()||before.size!==output.byteSize)throw Error('Terrain archive size differs');
      const digest=createHash('sha256');for await(const chunk of handle.createReadStream({autoClose:false}))digest.update(chunk);
      const after=await handle.stat();if(digest.digest('hex')!==output.sha256||before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('Terrain archive digest differs');
    }finally{await handle.close();}
  }
  const manifest=prepareMainlandTopographicDeployment({previous,receipt,expectedBuilderScriptSha256:sha(await readFile(new URL('./build-mainland-topographic.py',import.meta.url))),
    generatedAt:new Date().toISOString(),deploymentId:randomUUID(),environment:z.enum(['STAGING','PRODUCTION']).parse(args[9])});
  const output=args[7]!;if(!isAbsolute(output)||resolve(output)!==output)throw Error('Explicit immutable manifest output required');
  const file=await open(output,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await file.writeFile(canonicalJson(manifest)+'\n');await file.sync();}finally{await file.close();}
  console.log(JSON.stringify({manifest:output,catalogVersion:manifest.catalog.catalogVersion,activated:false}));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(error=>{console.error(error instanceof Error?error.message:'Topographic assembly failed');process.exitCode=1;});

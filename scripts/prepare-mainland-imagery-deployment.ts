import {createHash,randomUUID} from 'node:crypto';
import {constants} from 'node:fs';
import {open,readFile} from 'node:fs/promises';
import {isAbsolute,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {z} from 'zod';
import {canonicalJson,IsoDateTimeSchema,polygonBounds,RockdevCoverageV4Schema,RockdevGeoJsonAreaSchema,RockdevMapCatalogV4Schema,
  RockdevGeospatialDeploymentV4Schema,RockdevGeospatialDeploymentV5Schema,Sha256Schema,UuidSchema} from '@topomare/rockdev-contracts';
import {readGeospatialDeploymentManifest,RockdevGeospatialDeploymentManifestSchema} from './publish-geospatial-map-data.js';
import {reviseOrthophotoMosaicSources} from './lib/orthophoto-mosaic-binding.js';
import {applyReviewedDgtScales,DGT_ONLINE_SCALES,ORTHOPHOTO_DELIVERY_POLICY} from './lib/orthophoto-delivery-policy.js';

export const MAINLAND_IMAGERY_OVERVIEW_ID='dgt-ortofotos-2018-local-overview';
const metadataUrl='https://snig.dgterritorio.gov.pt/rndg/srv/api/records/daf5479d-29c8-4e0c-b7b8-0e1791891186/formatters/xml';
const capabilitiesUrl='https://cartografia.dgterritorio.gov.pt/ortos2018/service?SERVICE=WMTS&REQUEST=GetCapabilities';
const sha=(value:Uint8Array|string)=>createHash('sha256').update(value).digest('hex');
const count=z.number().int().nonnegative().safe();
const BuildSchema=z.object({passed:z.literal(true),archiveSha256:Sha256Schema,archiveByteSize:count.positive().max(8*1024**3),
  minimumZoom:z.literal(0),maximumZoom:z.literal(13),bounds:z.tuple([z.number(),z.number(),z.number(),z.number()]),
  qualificationSha256:Sha256Schema,sourceTiles:count.min(1000).max(6000),tiles:count.positive().max(20000),
  zoomInventory:z.array(z.tuple([count.max(13),count.positive()] )).length(14),nativeSha256:Sha256Schema}).strict();
const QualificationSchema=z.object({passed:z.literal(true),year:z.literal(2018),nativeResolutionMetres:z.number().refine(v=>Math.abs(v-18.7683105469)<1e-6),
  samples:z.array(z.object({name:z.enum(['Porto','Evora','Faro','Sesimbra']),col:count.max(72),row:count.max(127),sha256:Sha256Schema,
    opaquePixels:count.min(6554).max(65536)}).strict()).length(4),capabilitiesSha256:Sha256Schema,boundarySha256:Sha256Schema}).strict();
const SourceSchema=z.object({boundaryId:UuidSchema,sourceSha256:Sha256Schema,boundaryFileSha256:Sha256Schema,displayCoverageSha256:Sha256Schema,
  displayGeneralisationMetres:z.literal(5),official:z.array(z.object({name:z.string(),url:z.string().url(),sha256:Sha256Schema,byteSize:count.positive().max(1024**2)}).strict()).length(2),
  image:z.string().regex(/@sha256:[a-f0-9]{64}$/u),builderScriptSha256:Sha256Schema}).strict();
const WmsQualificationSchema=z.object({policy:z.literal(ORTHOPHOTO_DELIVERY_POLICY),observedAt:IsoDateTimeSchema,rounds:count.min(2).max(3),passed:z.literal(true),
  samples:z.array(z.object({round:count.min(1).max(3),sourceId:z.string(),site:z.string(),tile:z.tuple([count.max(24),count,count]),
    milliseconds:count,byteSize:count.positive().max(8*1024**2),sha256:Sha256Schema,nontransparent:count.positive().max(65536),centreAlpha:count.positive().max(255),passed:z.literal(true)}).strict()).min(48).max(72)}).strict();
export function prepareMainlandImageryDeployment(input:{previous:unknown;build:unknown;qualification:unknown;sourceBinding:unknown;coverage:unknown;
  wmsQualification:unknown;expectedBuilderScriptSha256:string;generatedAt:string;deploymentId:string;environment:'STAGING'|'PRODUCTION'}){
  const previous=RockdevGeospatialDeploymentManifestSchema.parse(input.previous),build=BuildSchema.parse(input.build),qualification=QualificationSchema.parse(input.qualification),
    binding=SourceSchema.parse(input.sourceBinding),coverage=RockdevGeoJsonAreaSchema.parse(input.coverage),wms=WmsQualificationSchema.parse(input.wmsQualification);
  if(previous.schemaVersion!==4&&previous.schemaVersion!==5)throw Error('Use an outdoor-aware imagery publication after deployment v6');
  IsoDateTimeSchema.parse(input.generatedAt);UuidSchema.parse(input.deploymentId);
  if(binding.builderScriptSha256!==input.expectedBuilderScriptSha256||qualification.boundarySha256!==binding.boundaryFileSha256||
    qualification.capabilitiesSha256!==binding.official.find(s=>s.name==='capabilities.xml'&&s.url===capabilitiesUrl)?.sha256||
    !binding.official.some(s=>s.name==='snig-2018.xml'&&s.url===metadataUrl)||new Set(qualification.samples.map(s=>s.name)).size!==4||
    build.zoomInventory.some(([z])=>z<0||z>13)||new Set(build.zoomInventory.map(([z])=>z)).size!==14||
    build.zoomInventory.reduce((sum,[_z,n])=>sum+n,0)!==build.tiles)
    throw Error('Overview source, builder or qualification binding differs');
  if(build.bounds[0]<-9.7||build.bounds[1]<36.8||build.bounds[2]>-6||build.bounds[3]>42.3)throw Error('Not a mainland overview');
  if(polygonBounds(coverage).some(([w,s,e,n])=>w<-9.7||s<36.8||e>-6||n>42.3))throw Error('Display coverage extends outside mainland');
  const sites:Record<string,readonly[number,number]>={Lisbon:[-9.14,38.73],Porto:[-8.61,41.16],Evora:[-7.91,38.57],Faro:[-7.94,37.03],Sesimbra:[-9.10,38.45],Braga:[-8.42,41.55]};
  const expected=new Set<string>();
  for(let round=1;round<=wms.rounds;round++)for(const policy of DGT_ONLINE_SCALES)
    for(const site of policy.sourceId==='dgt-ortofotos-2021'?['Porto','Braga']:['Lisbon','Porto','Evora','Faro','Sesimbra'])
      for(const z of [policy.minimumZoom,policy.minimumZoom===5?13:16])expected.add([round,policy.sourceId,site,z].join(':'));
  for(const sample of wms.samples){
    if(!expected.delete([sample.round,sample.sourceId,sample.site,sample.tile[0]].join(':')))throw Error('Duplicate or unexpected WMS qualification sample');
    const [longitude,latitude]=sites[sample.site]!,[z,x,y]=sample.tile;
    if(x!==Math.floor((longitude+180)/360*2**z)||y!==Math.floor((1-Math.asinh(Math.tan(latitude*Math.PI/180))/Math.PI)/2*2**z))
      throw Error('WMS qualification coordinates differ from the independently specified site');
  }
  if(expected.size)throw Error('WMS qualification is incomplete');
  if(previous.catalog.coverage.some(s=>s.sourceId===MAINLAND_IMAGERY_OVERVIEW_ID)||previous.artifacts.some(a=>a.sourceId===MAINLAND_IMAGERY_OVERVIEW_ID))
    throw Error('Never overwrite a retained overview; use a forward source release');
  const corrected=applyReviewedDgtScales(previous.catalog.coverage);
  const receipt={schemaVersion:1,contract:'topomare.rockdev.mainland-imagery-overview.v1',policy:ORTHOPHOTO_DELIVERY_POLICY,
    build,qualification,sourceBinding:binding,coverageSha256:sha(canonicalJson(coverage)),wmsQualification:wms};
  const receiptSha256=sha(canonicalJson(receipt)),fileName='mainland-dgt-2018-overview-'+build.archiveSha256+'.pmtiles';
  const artifact={artifactId:MAINLAND_IMAGERY_OVERVIEW_ID,sourceId:MAINLAND_IMAGERY_OVERVIEW_ID,fileName,sha256:build.archiveSha256,
    byteSize:build.archiveByteSize,acquisitionUrl:previous.publicMapOrigin+'/acquisition/'+fileName};
  const overview=RockdevCoverageV4Schema.parse({sourceId:MAINLAND_IMAGERY_OVERVIEW_ID,sourceVersion:'2018-wmts07-'+receiptSha256.slice(0,24),
    title:'Portugal mainland · DGT 2018 local overview (18.77 m)',territory:'MAINLAND',product:'ORTHOPHOTO',coverage,
    acquiredAt:'2018-01-01T00:00:00.000Z',datePrecision:'YEAR',resolutionMetres:qualification.nativeResolutionMetres,
    horizontalCrs:'EPSG:3857',verticalDatum:null,attribution:{text:'Informação geográfica cedida pela Direção-Geral do Território · Ortofotos 2018 · CC BY 4.0',url:metadataUrl},
    rights:{viewAllowed:true,offlineAllowed:true,analysisAllowed:false,redistributionAllowed:true,licenseUrl:'https://creativecommons.org/licenses/by/4.0/',
      reviewedAt:input.generatedAt,basisSha256:binding.official.find(s=>s.name==='snig-2018.xml')!.sha256,useRestrictions:[]},metadataUrl,
    minimumZoom:0,maximumZoom:22,state:'READY',stateReason:'Display overview at z0–13; coarse gap fallback above z13, never native 25 cm or analytical evidence.',detectorEligible:false,
    hosted:[{coverage,archiveUrl:previous.publicMapOrigin+'/maps/'+fileName,archiveSha256:build.archiveSha256,archiveByteSize:build.archiveByteSize,minimumZoom:0,maximumZoom:13}]});
  const catalogVersion='dgt-delivery-'+sha(canonicalJson({previous:previous.catalog.catalogVersion,receiptSha256,corrected})).slice(0,32);
  const catalog=RockdevMapCatalogV4Schema.parse({...previous.catalog,catalogVersion,generatedAt:input.generatedAt,
    sources:reviseOrthophotoMosaicSources(previous.catalog,catalogVersion),coverage:[...corrected,overview]});
  const result={...previous,catalog,deploymentId:input.deploymentId,generatedAt:input.generatedAt,environment:input.environment,
    previousCatalogVersion:previous.catalog.catalogVersion,artifacts:[...previous.artifacts,artifact],
    changedArtifactIds:[artifact.artifactId,...(previous.schemaVersion===5?previous.retiredArtifacts.map(a=>a.artifactId):[])],
    // Online coverage entries are constituents of the mosaic, not independent
    // artifact/catalog bindings in the publication protocol.
    changedCatalogIds:['ortofotos',MAINLAND_IMAGERY_OVERVIEW_ID],
    nationalDerivations:[...previous.nationalDerivations,{kind:'NATIONAL_IMAGERY',receiptSha256,receipt,outputs:[{artifactId:artifact.artifactId,sha256:artifact.sha256}]}],
    ...(previous.schemaVersion===5?{previousManifestSha256:sha(canonicalJson(previous))}:{})};
  return previous.schemaVersion===5?RockdevGeospatialDeploymentV5Schema.parse(result):RockdevGeospatialDeploymentV4Schema.parse(result);
}
async function bounded(path:string,maximum:number){
  if(!isAbsolute(path)||resolve(path)!==path)throw Error('Use normalized absolute input paths');
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await file.stat();if(!before.isFile()||before.size<1||before.size>maximum)throw Error('Unbounded input');
    const bytes=await file.readFile(),after=await file.stat();if(before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw Error('Input changed');return bytes;
  }finally{await file.close();}
}
async function main(){
  const args=process.argv.slice(2),keys=['--previous-manifest','--overview-root','--wms-qualification','--output','--environment'];
  if(args.length!==keys.length*2||keys.some((key,i)=>args[i*2]!==key))throw Error('Use '+keys.join(' <value> ')+' <value>');
  const root=args[3]!,get=async(path:string,max=1024**2)=>bounded(join(root,path),max),parse=(bytes:Buffer)=>JSON.parse(bytes.toString('utf8'));
  const build=BuildSchema.parse(parse(await get('output/receipt.json'))),qualificationBytes=await get('output/qualification.json'),binding=SourceSchema.parse(parse(await get('source-binding.json'))),
    coverageBytes=await get('display-coverage.geojson',2*1024**2);
  if(sha(qualificationBytes)!==build.qualificationSha256||sha(coverageBytes)!==binding.displayCoverageSha256)throw Error('Overview evidence digest differs');
  for(const source of binding.official)if(sha(await get(source.name))!==source.sha256)throw Error('Official metadata digest differs');
  if(!/creativecommons.org\/licenses\/by\/4.0/u.test((await get('snig-2018.xml')).toString('utf8')))throw Error('Reviewed redistribution licence absent');
  const file=await open(join(root,'output/mainland-dgt-2018-overview.pmtiles'),constants.O_RDONLY|constants.O_NOFOLLOW);
  try{const before=await file.stat();if(!before.isFile()||before.size!==build.archiveByteSize)throw Error('Archive size differs');
    const digest=createHash('sha256');for await(const chunk of file.createReadStream({autoClose:false}))digest.update(chunk);
    const after=await file.stat();if(digest.digest('hex')!==build.archiveSha256||before.mtimeMs!==after.mtimeMs)throw Error('Archive digest differs');
  }finally{await file.close();}
  const manifest=prepareMainlandImageryDeployment({previous:await readGeospatialDeploymentManifest(args[1]!),build,qualification:parse(qualificationBytes),sourceBinding:binding,coverage:parse(coverageBytes),
    wmsQualification:parse(await bounded(args[5]!,1024**2)),expectedBuilderScriptSha256:sha(await readFile(new URL('./build-mainland-imagery-overview.py',import.meta.url))),
    generatedAt:new Date().toISOString(),deploymentId:randomUUID(),environment:z.enum(['STAGING','PRODUCTION']).parse(args[9])});
  if(!isAbsolute(args[7]!)||resolve(args[7]!)!==args[7])throw Error('Absolute immutable output required');
  const output=await open(args[7]!,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await output.writeFile(canonicalJson(manifest)+'\n');await output.sync();}finally{await output.close();}
  console.log(JSON.stringify({manifest:args[7],catalogVersion:manifest.catalog.catalogVersion,activated:false}));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(error=>{console.error(error instanceof Error?error.message:'Overview preparation failed');process.exitCode=1;});

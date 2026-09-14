import {createHash,randomUUID} from "node:crypto";
import {constants} from "node:fs";
import {open} from "node:fs/promises";
import {isAbsolute,resolve} from "node:path";
import {fileURLToPath} from "node:url";
import {z} from "zod";
import {canonicalJson,IsoDateTimeSchema,RockdevGeoJsonAreaSchema,RockdevGeospatialDeploymentV4Schema,
  Sha256Schema,UuidSchema} from "@topomare/rockdev-contracts";
import {TerrainRenderReceiptSchema} from "./lib/terrain-render-receipt.js";

const MAXIMUM_JSON=8*1024**2,MAXIMUM_ARTIFACT=64*1024**3;
const Binding=z.object({path:z.string().min(1).max(4096),sha256:Sha256Schema,byteSize:z.number().int().positive().max(MAXIMUM_ARTIFACT)}).strict();
const Request=z.object({schemaVersion:z.literal(2),contract:z.literal("topomare.rockdev.visualization-terrain-build.v2"),
  source:Binding.extend({releaseId:z.string().trim().min(1).max(255)}),fallbackSource:Binding.nullable(),landMask:Binding,
  coverage:z.string().min(1).max(4096),coverageSha256:Sha256Schema,coverageByteSize:z.number().int().positive().max(MAXIMUM_JSON),
  output:z.string().min(1).max(4096),receipt:z.string().min(1).max(4096),temporaryDirectory:z.string().min(1).max(4096),
  builderImageDigest:z.string().regex(/^sha256:[a-f0-9]{64}$/u),gdalwarp:z.string().min(1).max(4096),pmtiles:z.string().min(1).max(4096),
}).strict();
const NamedRecord=z.object({sourceId:z.string().min(1).max(255)}).passthrough();
// The replaced display binding is historical input evidence. Every retained
// field and the complete assembled result must satisfy the current V4 schema.
const Previous=z.object({schemaVersion:z.literal(4),contract:z.literal("topomare.rockdev.geospatial-deployment.v4"),
  publicMapOrigin:z.string().url(),catalog:z.object({catalogVersion:z.string().min(1).max(255),
    sources:z.array(NamedRecord).min(1).max(1000),coverage:z.array(NamedRecord).max(10000)}).passthrough(),
  artifacts:z.array(NamedRecord).min(1).max(8192),derivationReceipts:z.array(z.object({kind:z.string()}).passthrough()).max(100),
}).passthrough();
const sha=(bytes:Uint8Array|string)=>createHash("sha256").update(bytes).digest("hex");

export function validateDiscoveryDerivationSourceBindings(rawRequest:unknown,rawReceipt:unknown) {
  const request=Request.parse(rawRequest),receipt=TerrainRenderReceiptSchema.parse(rawReceipt);
  const {receiptSha256,...basis}=receipt;
  // The Python V2 renderer records SIGMA as a floating-point1.0. Its basis
  // digest includes that JSON spelling; the catalog binds the entire raw file.
  const encodedBasis=canonicalJson(basis).replace('"sigmaPixels":1,','"sigmaPixels":1.0,');
  if(sha(encodedBasis)!==receiptSha256)throw new Error("Terrain receipt canonical digest differs");
  if(receipt.sourceReleaseId!==request.source.releaseId||receipt.sourceSha256!==request.source.sha256||
    receipt.fallbackSourceSha256!==(request.fallbackSource?.sha256??null)||receipt.builderImageDigest!==request.builderImageDigest||
    receipt.landMaskSha256!==request.landMask.sha256||receipt.landMaskByteSize!==request.landMask.byteSize||
    receipt.coverageSha256!==request.coverageSha256||receipt.coverageByteSize!==request.coverageByteSize)
    throw new Error("Current terrain derivation differs from its native source, land mask or verified coverage binding");
  return {request,receipt};
}

export function prepareDiscoveryGeospatialDeployment(input:{previous:unknown;request:unknown;terrainReceiptBytes:Buffer;coverageBytes:Buffer;
  landMaskBytes:Buffer;generatedAt:string;deploymentId:string;environment:"STAGING"|"PRODUCTION"}) {
  const previous=Previous.parse(input.previous),{request,receipt}=validateDiscoveryDerivationSourceBindings(input.request,JSON.parse(input.terrainReceiptBytes.toString("utf8")));
  IsoDateTimeSchema.parse(input.generatedAt);UuidSchema.parse(input.deploymentId);
  if(input.coverageBytes.length!==request.coverageByteSize||sha(input.coverageBytes)!==request.coverageSha256||
    input.landMaskBytes.length!==request.landMask.byteSize||sha(input.landMaskBytes)!==request.landMask.sha256)
    throw new Error("Current terrain coverage or land-mask bytes differ from the rendering evidence");
  const areaDocument=(bytes:Buffer)=>{const raw=JSON.parse(bytes.toString("utf8"));return RockdevGeoJsonAreaSchema.parse(raw.type==="Feature"?raw.geometry:raw);};
  const coverage=areaDocument(input.coverageBytes);areaDocument(input.landMaskBytes);
  const sourceId="arrabida-terrain-render",priorRender=previous.catalog.sources.filter(source=>source.sourceId===sourceId);
  if(priorRender.length!==1||previous.artifacts.filter(artifact=>artifact.sourceId===sourceId).length!==1)
    throw new Error("The current deployment must contain exactly one display terrain binding to replace");
  const receiptSha256=sha(input.terrainReceiptBytes),catalogVersion=`discovery-${sha(canonicalJson({previous:previous.catalog.catalogVersion,receiptSha256,coverage})).slice(0,32)}`;
  const archive={archiveUrl:`${previous.publicMapOrigin}/maps/${receipt.output.fileName}`,archiveSha256:receipt.output.sha256,archiveByteSize:receipt.output.byteSize};
  const render={...priorRender[0],sourceVersion:receipt.sourceVersion,title:"Arrábida · display terrain",coverage,...archive,
    minimumZoom:15,maximumZoom:16,nativeResolutionMetres:2,terrainPurpose:"VISUALIZATION",displayExaggeration:1,
    derivation:{algorithm:receipt.algorithm,sourceReleaseId:receipt.sourceReleaseId,sourceSha256:receipt.sourceSha256,receiptSha256}};
  const rewriteUrls=(value:unknown):unknown=>typeof value==="string"?value.replace(`/${previous.catalog.catalogVersion}/`,`/${catalogVersion}/`)
    :Array.isArray(value)?value.map(rewriteUrls):value&&typeof value==="object"?Object.fromEntries(Object.entries(value).map(([key,item])=>[key,rewriteUrls(item)])):value;
  const sources=previous.catalog.sources.map(source=>source.sourceId===sourceId?render:rewriteUrls(source));
  const changedCatalogIds=previous.catalog.sources.filter((source,index)=>canonicalJson(source)!==canonicalJson(sources[index])).map(source=>source.sourceId);
  const priorCoverage=previous.catalog.coverage.find(item=>item.sourceId.startsWith(`${sourceId}:`));
  if(!priorCoverage)throw new Error("Current national coverage lacks the display-terrain source record");
  const renderCoverage={...priorCoverage,sourceVersion:receipt.sourceVersion,title:render.title,coverage,state:"READY",stateReason:null,
    minimumZoom:15,maximumZoom:16,resolutionMetres:2,detectorEligible:false,hosted:[{...archive,coverage,minimumZoom:15,maximumZoom:16}]};
  const priorArtifact=previous.artifacts.find(item=>item.sourceId===sourceId)!;
  const artifact={...priorArtifact,artifactId:z.string().min(1).max(255).parse(priorArtifact.artifactId),...receipt.output,
    acquisitionUrl:`${previous.publicMapOrigin}/acquisition/${receipt.output.fileName}`};
  const derivation={receiptId:randomUUID(),kind:"TERRAIN_RENDER",toolImageDigest:receipt.builderImageDigest,receiptSha256,
    inputs:[{artifactId:"protected:dgt-native-display-mosaic",sha256:receipt.sourceSha256},
      {artifactId:"aoi:verified-land-mask",sha256:receipt.landMaskSha256},{artifactId:"aoi:display-coverage",sha256:receipt.coverageSha256},
      ...(receipt.fallbackSourceSha256?[{artifactId:"protected:fallback-dtm",sha256:receipt.fallbackSourceSha256}]:[])],
    outputs:[{artifactId:artifact.artifactId,sha256:receipt.output.sha256}],
    parametersSha256:sha(canonicalJson({algorithm:receipt.algorithm,sigmaPixels:1,rangeSigmaMetres:1.5,radiusPixels:3,z15Derivation:receipt.z15Derivation}))};
  return RockdevGeospatialDeploymentV4Schema.parse({...previous,deploymentId:input.deploymentId,environment:input.environment,
    generatedAt:input.generatedAt,previousCatalogVersion:previous.catalog.catalogVersion,changedArtifactIds:[sourceId],changedCatalogIds,
    catalog:{...previous.catalog,catalogVersion,generatedAt:input.generatedAt,sources,
      coverage:[...previous.catalog.coverage.filter(item=>!item.sourceId.startsWith(`${sourceId}:`)),renderCoverage]},
    artifacts:previous.artifacts.map(item=>item.sourceId===sourceId?artifact:item),
    derivationReceipts:[...previous.derivationReceipts.filter(item=>item.kind!=="TERRAIN_RENDER"),derivation]});
}

async function read(path:string,maximum=MAXIMUM_JSON) {
  if(!isAbsolute(path))throw new Error("Current assembly inputs require absolute paths");
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);
  try {const before=await file.stat();if(!before.isFile()||before.size<1||before.size>maximum)throw new Error("Current assembly input is not a bounded regular file");
    const bytes=await file.readFile(),after=await file.stat();
    if(before.ino!==after.ino||before.size!==after.size||before.mtimeMs!==after.mtimeMs)throw new Error("Assembly input changed while reading");return bytes;
  }finally{await file.close();}
}
async function verifyArtifact(path:string,binding:{sha256:string;byteSize:number}) {
  if(!isAbsolute(path))throw new Error("Current output artifact requires an absolute path");
  const file=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);const stream=file.createReadStream({autoClose:false,highWaterMark:1024**2});
  try {const before=await file.stat();if(!before.isFile()||before.size!==binding.byteSize||before.size>MAXIMUM_ARTIFACT)throw new Error("Display archive size differs");
    const hash=createHash("sha256");let count=0;for await(const chunk of stream){count+=chunk.length;if(count>binding.byteSize)throw new Error("Display archive grew");hash.update(chunk);}
    const after=await file.stat();if(hash.digest("hex")!==binding.sha256||count!==binding.byteSize||before.mtimeMs!==after.mtimeMs||before.size!==after.size)
      throw new Error("Display archive differs from its immutable derivation receipt");
  }finally{stream.destroy();await file.close();}
}
async function main() {
  const args=process.argv.slice(2),names=["--previous-manifest","--terrain-request","--terrain-receipt","--coverage","--land-mask","--artifact","--output","--environment"],values=new Map<string,string>();
  if(args.length!==names.length*2)throw new Error(`Use ${names.join(" <value> ")} <value>`);
  for(let i=0;i<args.length;i+=2){if(!names.includes(args[i]!)||values.has(args[i]!)||!args[i+1])throw new Error("Unknown, duplicate or empty current assembly option");values.set(args[i]!,args[i+1]!);}
  const terrainReceiptBytes=await read(values.get("--terrain-receipt")!);
  const receipt=TerrainRenderReceiptSchema.parse(JSON.parse(terrainReceiptBytes.toString("utf8")));
  await verifyArtifact(values.get("--artifact")!,receipt.output);
  const result=prepareDiscoveryGeospatialDeployment({previous:JSON.parse((await read(values.get("--previous-manifest")!)).toString("utf8")),
    request:JSON.parse((await read(values.get("--terrain-request")!)).toString("utf8")),terrainReceiptBytes,
    coverageBytes:await read(values.get("--coverage")!),landMaskBytes:await read(values.get("--land-mask")!),
    generatedAt:new Date().toISOString(),deploymentId:randomUUID(),environment:z.enum(["STAGING","PRODUCTION"]).parse(values.get("--environment"))});
  const outputPath=values.get("--output")!;if(!isAbsolute(outputPath))throw new Error("Current assembly output requires an absolute path");
  const output=await open(outputPath,constants.O_WRONLY|constants.O_CREAT|constants.O_EXCL|constants.O_NOFOLLOW,0o600);
  try{await output.writeFile(canonicalJson(result)+"\n");await output.sync();}finally{await output.close();}
  console.log(JSON.stringify({output:outputPath,catalogVersion:result.catalog.catalogVersion,terrainSha256:receipt.output.sha256}));
}
if(process.argv[1]&&resolve(process.argv[1])===fileURLToPath(import.meta.url))void main().catch(error=>{console.error(error instanceof Error?error.message:"Current map assembly failed");process.exitCode=1;});

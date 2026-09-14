import {createHash,randomUUID} from "node:crypto";
import {constants} from "node:fs";
import {open,readFile,mkdir,link,copyFile,writeFile,stat} from "node:fs/promises";
import {join,resolve} from "node:path";
import {canonicalJson,rectangle,RockdevMapCatalogV3Schema,RockdevTrailRoutingGraphV2Schema,
  RockdevMapSourceV4Schema,RockdevGeospatialDeploymentV4Schema} from "@topomare/rockdev-contracts";
import {nationalMapCatalog} from "../services/api/src/rockdev/national-map-catalog.js";

const root=resolve(process.argv[2]??""),out=resolve(process.argv[3]??"");
if(process.argv.length!==4||root==="/"||out==="/")throw Error("usage: prepare-national-map-deployment.ts /absolute/artifact-root /absolute/output");
const digest=(v:unknown)=>createHash("sha256").update(canonicalJson(v)).digest("hex");
async function json(path:string) {const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{
  if((await h.stat()).size>8*1024**2)throw Error("input manifest exceeds its byte bound");return JSON.parse(await h.readFile("utf8"));}finally{await h.close();}}
async function binding(path:string,expected?:{sha256:string;byteSize:number}) {
  const h=await open(path,constants.O_RDONLY|constants.O_NOFOLLOW);try{
    const s=await h.stat();if(!s.isFile()||s.size<1||s.size>64*1024**3)throw Error("artifact exceeds its byte bound");
    const hash=createHash("sha256");for await(const b of h.createReadStream({autoClose:false}))hash.update(b);
    const value={sha256:hash.digest("hex"),byteSize:s.size};
    if(expected&&(expected.sha256!==value.sha256||expected.byteSize!==value.byteSize))throw Error("artifact differs from derivation receipt");return value;
  }finally{await h.close();}
}
await mkdir(out,{recursive:true,mode:0o700});await mkdir(join(out,"artifacts"),{recursive:true,mode:0o700});
const legacy=RockdevMapCatalogV3Schema.parse(await json(join(root,"previous-map-catalog.json")));
const previous=await json(join(root,"previous-geospatial-manifest.json"));
const terrain=await json(join(root,"terrain/national-terrain.receipt.json"));
await binding(join(root,"terrain",terrain.fileName),terrain);
const trails=await json(join(root,"trails/receipt.json"));
const trailArchive=await binding(join(root,"trails/national-trails-v1.pmtiles"));
const origin="https://rockdev.topomare.de",coverage=rectangle([-32,29,-5.9,42.5]);
const graph=RockdevTrailRoutingGraphV2Schema.parse({contract:"topomare.rockdev.trail-routing-graph.v2",graphVersion:trails.graphVersion,
  sourceSnapshot:trails.sourceSnapshot,coverage,shards:trails.shards.map((s:Record<string,unknown>)=>({
    contract:"topomare.rockdev.trail-routing-graph.v1",shardId:`portugal-routing-${s.key}`,graphVersion:trails.graphVersion,
    archiveUrl:`${origin}/maps/${s.fileName}`,archiveSha256:s.sha256,archiveByteSize:s.byteSize,sourceSnapshot:trails.sourceSnapshot,
    coverage:rectangle(s.bounds as [number,number,number,number]),nodeCount:s.nodes,edgeCount:s.edges}))});
const legacyTrails=legacy.sources.find(s=>s.kind==="VECTOR_TRAILS_PMTILES")!;
const trailName=`national-trails-${trailArchive.sha256.slice(0,24)}.pmtiles`;
const source=RockdevMapSourceV4Schema.parse({...legacyTrails,sourceId:"portugal-trails",regionId:undefined,
  sourceVersion:trails.graphVersion,title:"Portugal · trails and paths",coverage,minimumZoom:10,maximumZoom:15,
  defaultPriority:200,archiveUrl:`${origin}/maps/${trailName}`,archiveSha256:trailArchive.sha256,archiveByteSize:trailArchive.byteSize,
  sourceSnapshot:trails.sourceSnapshot,attribution:{text:"© OpenStreetMap contributors · ODbL",url:"https://www.openstreetmap.org/copyright"}});
const catalog=nationalMapCatalog(legacy,{terrain,trails:{source,graph}});
const newFiles=[{sourceId:source.sourceId,fileName:trailName,...trailArchive,path:join(root,"trails/national-trails-v1.pmtiles")},
  {sourceId:"portugal-copernicus-dsm",fileName:terrain.fileName,sha256:terrain.sha256,byteSize:terrain.byteSize,path:join(root,"terrain",terrain.fileName)},
  ...trails.shards.map((s:{key:string;fileName:string;sha256:string;byteSize:number})=>({sourceId:`portugal-routing-${s.key}`,fileName:s.fileName,
    sha256:s.sha256,byteSize:s.byteSize,path:join(root,"trails",s.key,"graph.pbf")}))];
for(const file of newFiles) {
  await binding(file.path,file);const destination=join(out,"artifacts",file.fileName);
  try{await link(file.path,destination);}catch(e){if((e as NodeJS.ErrnoException).code==="EXDEV")await copyFile(file.path,destination,constants.COPYFILE_EXCL);
    else if((e as NodeJS.ErrnoException).code==="EEXIST")await binding(destination,file);else throw e;}
}
const newArtifacts=newFiles.map(({sourceId,fileName,sha256,byteSize})=>({artifactId:sourceId,sourceId,fileName,sha256,byteSize,acquisitionUrl:`${origin}/acquisition/${fileName}`}));
const catalogIds=new Set(catalog.sources.filter(s=>"archiveUrl" in s).map(s=>s.sourceId));
const artifacts=[...previous.artifacts.filter((a:{sourceId:string})=>catalogIds.has(a.sourceId)),...newArtifacts];
const renderer={image:"ghcr.io/batestinha/rockdev-terrain-detector-worker@sha256:e31e33bdf1b89b2f972d30e46a14c54089c63fc97e503229e0b785d3b9edcad6",
  minimumZoom:10,maximumZoom:15,featureDropping:false,layers:["trails","trail_junctions"],archive:trailArchive};
const trailReceipt={...trails,renderer};
const manifest=RockdevGeospatialDeploymentV4Schema.parse({schemaVersion:4,contract:"topomare.rockdev.geospatial-deployment.v4",
  deploymentId:randomUUID(),environment:"PRODUCTION",usageClass:"NON_COMMERCIAL",publicMapOrigin:origin,
  previousCatalogVersion:legacy.catalogVersion,changedCatalogIds:["ortofotos",...newArtifacts.map(a=>a.sourceId)],
  changedArtifactIds:newArtifacts.map(a=>a.artifactId),catalog,artifacts,derivationReceipts:previous.derivationReceipts,
  nationalDerivations:[{kind:"NATIONAL_DSM",receipt:terrain,receiptSha256:digest(terrain),outputs:[{artifactId:"portugal-copernicus-dsm",sha256:terrain.sha256}]},
    {kind:"NATIONAL_TRAILS",receipt:trailReceipt,receiptSha256:digest(trailReceipt),outputs:newArtifacts.filter(a=>a.sourceId!=="portugal-copernicus-dsm").map(a=>({artifactId:a.artifactId,sha256:a.sha256}))}],
  generatedAt:new Date().toISOString()});
await writeFile(join(out,"catalog.json"),JSON.stringify(catalog),{flag:"wx",mode:0o600});
await writeFile(join(out,"geospatial-deployment-manifest-v4.json"),JSON.stringify(manifest),{flag:"wx",mode:0o600});
console.log(JSON.stringify({catalogVersion:catalog.catalogVersion,catalogBytes:Buffer.byteLength(JSON.stringify(catalog)),artifacts:artifacts.length,
  newArtifactBytes:newFiles.reduce((sum,f)=>sum+f.byteSize,0),retainedFiles:artifacts.filter(a=>!newArtifacts.some(n=>n.artifactId===a.artifactId)).map(a=>a.fileName)}));

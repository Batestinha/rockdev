import {createHash} from "node:crypto";
import {createReadStream} from "node:fs";
import {mkdir,open,readFile,rename,stat,unlink,writeFile} from "node:fs/promises";
import {join,resolve} from "node:path";
import {createInterface} from "node:readline";
import {z} from "zod";
import {rectangle} from "@topomare/rockdev-contracts";
import {buildTrailArtifacts} from "./build-trail-artifacts.js";

const hashFile=async(path:string)=>{const hash=createHash("sha256");for await(const chunk of createReadStream(path))hash.update(chunk);return hash.digest("hex");};
const sourceRoot=resolve(process.argv[2]!),outputRoot=resolve(process.argv[3]!);
if(process.argv.length!==4||sourceRoot==="/"||outputRoot==="/")throw new Error("usage: build-national-trails.ts /absolute/highway-shards /absolute/output");
const manifest=z.object({inputSha256:z.string().regex(/^[a-f0-9]{64}$/),sourceSnapshot:z.string().datetime({offset:true}),
  shards:z.array(z.object({fileName:z.string().regex(/^-?[0-9]+_-?[0-9]+\.geojsonseq$/),bounds:z.tuple([z.number(),z.number(),z.number(),z.number()]),
    sha256:z.string().regex(/^[a-f0-9]{64}$/),byteSize:z.number().int().positive().max(64*1024*1024)})).max(4096)}).parse(JSON.parse(await readFile(join(sourceRoot,"receipt.json"),"utf8")));
await mkdir(outputRoot,{recursive:true,mode:0o700});
const version=`portugal-trails-${manifest.inputSha256.slice(0,24)}-v1`,areaPath=join(outputRoot,"extract-bounds.geojson");
await writeFile(areaPath,JSON.stringify(rectangle([-32,29,-5,43])));
const receipts:Record<string,unknown>[]=[];
const outputNames=["trails.geojsonseq","junctions.geojsonseq","graph.pbf","access.geojsonseq"] as const;
for(const shard of manifest.shards) {
  const key=shard.fileName.replace(".geojsonseq",""),directory=join(outputRoot,key);await mkdir(directory,{recursive:true,mode:0o700});
  const receiptPath=join(directory,"receipt.json");
  try {
    const retained=JSON.parse(await readFile(receiptPath,"utf8"));
    if(retained.inputSha256!==shard.sha256||retained.graphVersion!==version)throw new Error("retained routing input changed");
    if(!retained.artifactDigests)throw new Error("legacy receipt needs a fresh independent build with complete output digests");
    for(const name of outputNames)if(await hashFile(join(directory,name))!==retained.artifactDigests[name])throw new Error(`retained ${name} changed`);
    receipts.push(retained);continue;
  } catch(error){if((error as NodeJS.ErrnoException).code!=="ENOENT")throw error;}
  for(const name of outputNames) {
    await unlink(join(directory,name)).catch(error=>{if(error.code!=="ENOENT")throw error;});
  }
  const inputPath=join(sourceRoot,shard.fileName);
  if((await stat(inputPath)).size!==shard.byteSize||await hashFile(inputPath)!==shard.sha256)throw new Error("highway shard differs from receipt");
  const result=await buildTrailArtifacts({geoJsonSequencePath:inputPath,landAreaPath:areaPath,
    outputTrailsPath:join(directory,"trails.geojsonseq"),outputJunctionsPath:join(directory,"junctions.geojsonseq"),
    outputGraphPath:join(directory,"graph.pbf"),outputAccessWaysPath:join(directory,"access.geojsonseq"),
    graphVersion:version,sourceSnapshot:manifest.sourceSnapshot});
  const graphPath=join(directory,"graph.pbf"),sha256=await hashFile(graphPath),fileName=`national-routing-${key}-${sha256.slice(0,16)}.pbf`;
  const receipt={key,fileName,graphVersion:version,sourceSnapshot:manifest.sourceSnapshot,inputSha256:shard.sha256,bounds:shard.bounds,
    sha256,byteSize:(await stat(graphPath)).size,artifactDigests:Object.fromEntries(await Promise.all(outputNames.map(async name=>[name,await hashFile(join(directory,name))]))),...result};
  await writeFile(receiptPath,JSON.stringify(receipt));receipts.push(receipt);
  process.stdout.write(`${JSON.stringify({key,features:result.features,nodes:result.nodes,edges:result.edges})}\n`);
}
// Render each way/junction once. Routing shards intentionally overlap at seams.
for(const kind of ["trails","junctions"] as const) {
  const path=join(outputRoot,`national-${kind}.geojsonseq`),temporary=path+".partial";
  const output=await open(temporary,"w",0o600);
  try {
    for(const receipt of receipts) {
      const key=receipt.key as string;
      for await(const line of createInterface({input:createReadStream(join(outputRoot,key,`${kind}.geojsonseq`)),crlfDelay:Infinity})) {
        if(!line.trim())continue;
        const feature=JSON.parse(line),point=kind==="trails"?feature.geometry.coordinates[0]:feature.geometry.coordinates;
        if(`${Math.floor(point[0]*4)}_${Math.floor(point[1]*4)}`===key)await output.write(line+"\n");
      }
    }
    await output.sync();
  } finally {await output.close();}
  await rename(temporary,path);
}
await writeFile(join(outputRoot,"receipt.json"),JSON.stringify({algorithm:"BOUNDED_OSM_TRAIL_SHARDS_V1",graphVersion:version,
  sourceSnapshot:manifest.sourceSnapshot,inputSha256:manifest.inputSha256,shards:receipts,
  renderInputs:Object.fromEntries(await Promise.all(["trails","junctions"].map(async kind=>[kind,await hashFile(join(outputRoot,`national-${kind}.geojsonseq`))])))},null,2)+"\n");

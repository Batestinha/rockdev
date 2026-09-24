import {constants} from 'node:fs';
import {createHash} from 'node:crypto';
import {open,realpath} from 'node:fs/promises';
import {resolve} from 'node:path';
import {canonicalJson,LnegRasterReleaseSchema,type DiscoveryArtifact} from '@topomare/rockdev-contracts';
import {PublishedRasterReader} from '@topomare/rockdev-map-delivery';
import {DiscoveryArtifactStore} from '../services/api/src/rockdev/discovery-artifact-store.js';

const [manifestPath,storeRoot]=process.argv.slice(2);
if(!manifestPath?.startsWith('/')||!storeRoot?.startsWith('/')||await realpath(manifestPath)!==resolve(manifestPath))
  throw Error('Usage: verify-lneg-raster-release.ts <absolute-manifest.json> <absolute-artifact-store>');
const handle=await open(manifestPath,constants.O_RDONLY|constants.O_NOFOLLOW);
let bytes:Buffer;
try{const info=await handle.stat();if(!info.isFile()||info.size<1||info.size>16*1024**2)
  throw Error('LNEG release manifest exceeds 16 MiB');
  bytes=await handle.readFile();
}finally{await handle.close();}
const packet=LnegRasterReleaseSchema.parse(JSON.parse(bytes.toString('utf8'))),
  {id:unusedId,manifestSha256,...content}=packet;
if(createHash('sha256').update(canonicalJson(content)).digest('hex')!==manifestSha256)
  throw Error('LNEG release manifest digest differs');
const store=new DiscoveryArtifactStore(storeRoot),reader=new PublishedRasterReader(artifact=>store.path(artifact));
const artifacts=new Map<string,DiscoveryArtifact>();
const add=(artifact:DiscoveryArtifact)=>{const prior=artifacts.get(artifact.sha256);
  if(prior&&JSON.stringify(prior)!==JSON.stringify(artifact))throw Error('LNEG artifact metadata conflicts');
  artifacts.set(artifact.sha256,artifact);
};
add(packet.coverageAudit);
for(const map of packet.maps){
  for(const original of map.originals)add(original.artifact);
  add(map.georeference.report);
  for(const legend of map.printedLegends)add(legend);
  add(map.tiles.artifact);
}
let count=0,byteSize=0;
for(const artifact of artifacts.values()){
  await store.verify(artifact);
  count++;byteSize+=artifact.byteSize;
  if(count%100===0)process.stdout.write(`verified ${count}/${artifacts.size}\n`);
}
for(const map of packet.maps)await reader.verifyRasterArchive(map.tiles.artifact,map.tiles.minimumZoom,map.tiles.maximumZoom);
process.stdout.write(JSON.stringify({releaseId:packet.id,maps:packet.maps.length,artifacts:count,artifactBytes:byteSize,
  fileSha256:createHash('sha256').update(bytes).digest('hex')})+'\n');

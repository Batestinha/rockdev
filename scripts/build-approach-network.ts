import {isAbsolute} from 'node:path';
import {buildApproachNetworkArtifacts} from './approach-network-artifacts.js';
const [sourceRoot,mapStoreRoot,expectedSourceSha256]=process.argv.slice(2);
if(!sourceRoot||!mapStoreRoot||!expectedSourceSha256||!isAbsolute(sourceRoot)||!isAbsolute(mapStoreRoot)||
  sourceRoot==='/'||mapStoreRoot==='/'||process.argv.length!==5)
  throw Error('usage: build-approach-network.ts /absolute/highway-export /absolute/map-store reviewed-source-sha256');
const result=await buildApproachNetworkArtifacts({sourceRoot,mapStoreRoot,expectedSourceSha256});
process.stdout.write(`${JSON.stringify(result.receipt)}\n`);

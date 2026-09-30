import {createHash} from 'node:crypto';
import {ApproachNetworkManifestSchema,ApproachNetworkShardSchema,canonicalJson} from '@topomare/rockdev-contracts';
const sha=(value:string)=>createHash('sha256').update(value).digest('hex');
export function authoringNetworkFixture(){
  const shard=ApproachNetworkShardSchema.parse({schemaVersion:1,contract:'topomare.rockdev.approach-network-shard.v1',
    releaseId:'test-pinned-pedestrian',shardId:'mainland-cell',bounds:[-9.2,38.3,-9,38.6],edges:[{
      edgeId:'osm-way-123-0-1',wayId:'123',fromNode:'1',toNode:'2',nodeIds:['1','2'],
      coordinates:[[-9.085,38.445],[-9.084,38.445]],direction:'BOTH',tags:{highway:'residential',surface:'asphalt'}}]});
  const bytes=canonicalJson(shard);
  const manifest=ApproachNetworkManifestSchema.parse({schemaVersion:1,contract:'topomare.rockdev.approach-network.v1',
    releaseId:shard.releaseId,createdAt:'2026-09-30T00:00:00Z',source:{kind:'OSM_HIGHWAY',snapshot:'pinned-test',sha256:'c'.repeat(64),license:'ODbL-1.0',attribution:'OSM test'},
    shards:[{shardId:shard.shardId,bounds:shard.bounds,sha256:sha(bytes),byteSize:Buffer.byteLength(bytes),path:'approach-network/test-pinned-pedestrian/mainland-cell.json'}]});
  return {shard,manifest,bytes,selection:{manifest,binding:{releaseId:manifest.releaseId,manifestSha256:sha(canonicalJson(manifest))},role:'CURRENT' as const,shardIds:[shard.shardId]}};
}

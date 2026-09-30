import {createHash} from 'node:crypto';
import {lstat,readFile,realpath} from 'node:fs/promises';
import {isAbsolute,join,relative} from 'node:path';
import {ApproachNetworkManifestSchema,ApproachNetworkShardSchema,ApproachSnapError,approachNetworkShardsForAnchors,
  canonicalJson,snapApproach,type ApproachCoordinate,type ApproachFollowSection,type ApproachNetworkManifest,
  type ApproachNetworkShard} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {PoolClient} from 'pg';
const digest=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');

export class ApproachNetworkService{
  constructor(private readonly pool:DatabasePool,private readonly mapStoreRoot:string){
    if(!isAbsolute(mapStoreRoot))throw Error('Approach network needs an absolute immutable map-store root');
  }
  async current(snapshotClient?:PoolClient){
    const row=(await (snapshotClient??this.pool).query<{release_id:string;manifest_sha256:string}>(`SELECT release.release_id,release.manifest_sha256
      FROM rockdev.shared_approach_runtime_state state JOIN rockdev.approach_network_releases release ON release.release_id=state.network_release_id
      WHERE state.singleton AND state.enabled`)).rows[0];
    return row?{releaseId:row.release_id,manifestSha256:row.manifest_sha256}:null;
  }
  async manifest(releaseId:string,expectedSha?:string,snapshotClient?:PoolClient):Promise<{manifest:ApproachNetworkManifest;sha256:string}>{
    const row=(await (snapshotClient??this.pool).query<{manifest:unknown;manifest_sha256:string}>(
      `SELECT manifest,manifest_sha256 FROM rockdev.approach_network_releases WHERE release_id=$1`,[releaseId])).rows[0];
    if(!row)throw new ApproachSnapError('MISSING_COVERAGE','This pinned network release is unavailable. Retain the draft and restore its saved network coverage.');
    const manifest=ApproachNetworkManifestSchema.parse(row.manifest);
    if(manifest.releaseId!==releaseId||digest(canonicalJson(manifest))!==row.manifest_sha256||expectedSha&&expectedSha!==row.manifest_sha256)
      throw Error('Pinned approach network manifest digest does not match');
    return {manifest,sha256:row.manifest_sha256};
  }
  async shard(manifest:ApproachNetworkManifest,shardId:string):Promise<{shard:ApproachNetworkShard;bytes:Buffer;sha256:string}>{
    const descriptor=manifest.shards.find(s=>s.shardId===shardId);
    if(!descriptor)throw new ApproachSnapError('MISSING_COVERAGE','This shard is absent from the pinned network release.');
    const path=join(this.mapStoreRoot,descriptor.path),info=await lstat(path);
    if(!info.isFile()||info.isSymbolicLink()||info.size!==descriptor.byteSize)throw Error('Network shard file differs from its immutable descriptor');
    const root=await realpath(this.mapStoreRoot),resolved=await realpath(path),inside=relative(root,resolved);
    if(inside.startsWith('..')||isAbsolute(inside))throw Error('Network shard is outside the immutable map store');
    const bytes=await readFile(path);
    if(bytes.length!==descriptor.byteSize||digest(bytes)!==descriptor.sha256)throw Error('Network shard checksum differs from the pinned manifest');
    const shard=ApproachNetworkShardSchema.parse(JSON.parse(bytes.toString('utf8')));
    if(shard.releaseId!==manifest.releaseId||shard.shardId!==descriptor.shardId||canonicalJson(shard.bounds)!==canonicalJson(descriptor.bounds))
      throw Error('Network shard identity differs from its immutable descriptor');
    return {shard,bytes,sha256:descriptor.sha256};
  }
  async snap(binding:{releaseId:string;manifestSha256:string},anchors:ApproachCoordinate[],radiusMetres:number){
    const {manifest}=await this.manifest(binding.releaseId,binding.manifestSha256),descriptors=approachNetworkShardsForAnchors(manifest,anchors);
    if(descriptors.length>256||descriptors.reduce((sum,s)=>sum+s.byteSize,0)>64*1024*1024)
      throw new ApproachSnapError('SEARCH_LIMIT','This selection exceeds the authoring network limit. Add shorter Follow sections or use Free.');
    const shards:ApproachNetworkShard[]=[];
    // Keep file verification bounded; no parallel accumulation of national data.
    for(const descriptor of descriptors)shards.push((await this.shard(manifest,descriptor.shardId)).shard);
    const result=snapApproach(shards,anchors,radiusMetres);
    if(result.coordinates.length>16_384||result.steps.length>8192)throw new ApproachSnapError('SEARCH_LIMIT','This section is too long. Split it into shorter Follow sections.');
    return result;
  }
  async validate(section:ApproachFollowSection){
    const expected=await this.snap(section.network,section.anchors,section.radiusMetres);
    if(canonicalJson(expected.coordinates)!==canonicalJson(section.coordinates)||canonicalJson(expected.steps)!==canonicalJson(section.steps)||
      canonicalJson(expected.connectors)!==canonicalJson(section.connectors))throw Error('Follow section does not match the pinned pedestrian network and anchor evidence');
  }
}

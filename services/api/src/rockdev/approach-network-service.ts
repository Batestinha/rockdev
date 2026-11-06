import type {GeographyClient} from '@topomare/geography-client';
import {createHash} from 'node:crypto';
import {isAbsolute} from 'node:path';
import {readPinnedApproachShard} from '@topomare/rockdev-map-delivery';
import {ApproachNetworkShardSchema,ApproachNetworkManifestSchema,ApproachSnapError,approachNetworkShardsForAnchors,
  ApproachRecordSchema,ApproachRecordV3Schema,canonicalJson,prepareApproachNetwork,snapApproach,type ApproachNetworkPrepared,type NationalPackApproachNetwork,type ApproachCoordinate,type ApproachFollowSection,type ApproachNetworkManifest,
  type ApproachNetworkShard} from '@topomare/rockdev-contracts';
import type {DatabasePool} from '../database.js';
import type {PoolClient} from 'pg';
import type {ClimbingClient} from '@topomare/rockexplorer/climbing/client';
import {projectAccess} from '@topomare/rockexplorer/climbing/access-projection';
import {climbingActorCredential} from './climbing-actor.js';
type SnapMemo={manifests:Map<string,ApproachNetworkManifest>;shards:Map<string,ApproachNetworkShard>;prepared:Map<string,ApproachNetworkPrepared>};
const digest=(bytes:string|Buffer)=>createHash('sha256').update(bytes).digest('hex');

type SnapEvidence=Pick<ApproachFollowSection,'coordinates'|'steps'|'connectors'>;
// Browser engines can differ in the last bits of trigonometric calculations.
// Keep topology, vertex counts, exact endpoints and connector structure strict;
// allow only microscopic numerical noise in computed positions/fractions.
export function sameApproachSnapEvidence(expected:SnapEvidence,actual:SnapEvidence){
  const coordinate=(a:ApproachCoordinate,b:ApproachCoordinate)=>Math.abs(a[0]-b[0])<=1e-10&&Math.abs(a[1]-b[1])<=1e-10;
  const coordinates=(a:ApproachCoordinate[],b:ApproachCoordinate[])=>a.length===b.length&&a.every((p,i)=>coordinate(p,b[i]!));
  const exact=(a:ApproachCoordinate|undefined,b:ApproachCoordinate|undefined)=>Boolean(a&&b&&a[0]===b[0]&&a[1]===b[1]);
  return exact(expected.coordinates[0],actual.coordinates[0])&&exact(expected.coordinates.at(-1),actual.coordinates.at(-1))&&
    coordinates(expected.coordinates,actual.coordinates)&&expected.steps.length===actual.steps.length&&
    expected.steps.every((step,i)=>{const other=actual.steps[i]!;return step.edgeId===other.edgeId&&
      Math.abs(step.fromFraction-other.fromFraction)<=1e-12&&Math.abs(step.toFraction-other.toFraction)<=1e-12;})&&
    expected.connectors.length===actual.connectors.length&&expected.connectors.every((connector,i)=>{
      const other=actual.connectors[i]!;return connector.mode===other.mode&&coordinates(connector.coordinates,other.coordinates);});
}

export class ApproachNetworkService{
  constructor(private readonly pool:DatabasePool,private readonly mapStoreRoot:string,private readonly geography?:GeographyClient,
    private readonly climbing?:ClimbingClient){
    if(!isAbsolute(mapStoreRoot))throw Error('Approach network needs an absolute immutable map-store root');
  }
  async current(snapshotClient?:PoolClient){
    if(this.geography)return this.geography.rpc<{releaseId:string;manifestSha256:string}|null>('network.current');
    const row=(await (snapshotClient??this.pool).query<{release_id:string;manifest_sha256:string}>(`SELECT release.release_id,release.manifest_sha256
      FROM rockdev.shared_approach_runtime_state state JOIN rockdev.approach_network_releases release ON release.release_id=state.network_release_id
      WHERE state.singleton AND state.enabled`)).rows[0];
    return row?{releaseId:row.release_id,manifestSha256:row.manifest_sha256}:null;
  }
  async manifest(releaseId:string,expectedSha?:string,snapshotClient?:PoolClient):Promise<{manifest:ApproachNetworkManifest;sha256:string}>{
    if(this.geography){const result=await this.geography.rpc<{manifest:unknown;sha256:string}>('network.manifest',[releaseId]);const manifest=ApproachNetworkManifestSchema.parse(result.manifest);if(manifest.releaseId!==releaseId||digest(canonicalJson(manifest))!==result.sha256||expectedSha&&expectedSha!==result.sha256)throw Error('Pinned approach network manifest digest does not match');return {manifest,sha256:result.sha256};}
    const row=(await (snapshotClient??this.pool).query<{manifest:unknown;manifest_sha256:string}>(
      `SELECT manifest,manifest_sha256 FROM rockdev.approach_network_releases WHERE release_id=$1`,[releaseId])).rows[0];
    if(!row)throw new ApproachSnapError('MISSING_COVERAGE','This pinned network release is unavailable. Retain the draft and restore its saved network coverage.');
    const manifest=ApproachNetworkManifestSchema.parse(row.manifest);
    if(manifest.releaseId!==releaseId||digest(canonicalJson(manifest))!==row.manifest_sha256||expectedSha&&expectedSha!==row.manifest_sha256)
      throw Error('Pinned approach network manifest digest does not match');
    return {manifest,sha256:row.manifest_sha256};
  }
  async shard(manifest:ApproachNetworkManifest,shardId:string):Promise<{shard:ApproachNetworkShard;bytes:Buffer;sha256:string}>{
    if(this.geography){const descriptor=manifest.shards.find(s=>s.shardId===shardId);if(!descriptor)throw new ApproachSnapError('MISSING_COVERAGE','Pinned network shard is unavailable');const {bytes}=await this.geography.binary('network.shard',[manifest.releaseId,shardId]);if(bytes.length!==descriptor.byteSize||digest(bytes)!==descriptor.sha256)throw Error('Pinned approach network shard integrity');const shard=ApproachNetworkShardSchema.parse(JSON.parse(bytes.toString('utf8')));if(shard.releaseId!==manifest.releaseId||shard.shardId!==shardId||canonicalJson(shard.bounds)!==canonicalJson(descriptor.bounds))throw Error('Pinned network shard identity differs');return {shard,bytes,sha256:descriptor.sha256};}
    return readPinnedApproachShard(this.mapStoreRoot,manifest,shardId);
  }
  async snap(binding:{releaseId:string;manifestSha256:string},anchors:ApproachCoordinate[],radiusMetres:number,memo?:SnapMemo){
    const manifestKey=`${binding.releaseId}:${binding.manifestSha256}`;
    let manifest=memo?.manifests.get(manifestKey);
    if(!manifest){({manifest}=await this.manifest(binding.releaseId,binding.manifestSha256));memo?.manifests.set(manifestKey,manifest);}
    const descriptors=approachNetworkShardsForAnchors(manifest,anchors);
    if(descriptors.length>256||descriptors.reduce((sum,s)=>sum+s.byteSize,0)>64*1024*1024)
      throw new ApproachSnapError('SEARCH_LIMIT','This selection exceeds the authoring network limit. Add shorter Follow sections or use Free.');
    const shards:ApproachNetworkShard[]=[];
    // Keep file verification bounded; no parallel accumulation of national data.
    for(const descriptor of descriptors){const key=`${binding.releaseId}:${descriptor.shardId}`;
      let shard=memo?.shards.get(key);if(!shard){({shard}=await this.shard(manifest,descriptor.shardId));memo?.shards.set(key,shard);}shards.push(shard);}
    const preparedKey=`${binding.releaseId}:${descriptors.map(d=>d.shardId).join(',')}`;
    let prepared=memo?.prepared.get(preparedKey);
    if(!prepared&&memo){prepared=prepareApproachNetwork(shards);memo.prepared.set(preparedKey,prepared);}
    const result=snapApproach(shards,anchors,radiusMetres,prepared?{prepared}:{});
    if(result.coordinates.length>16_384||result.steps.length>8192)throw new ApproachSnapError('SEARCH_LIMIT','This section is too long. Split it into shorter Follow sections.');
    return result;
  }
  async validate(section:ApproachFollowSection,memo?:SnapMemo){
    const expected=await this.snap(section.network,section.anchors,section.radiusMetres,memo);
    if(!sameApproachSnapEvidence(expected,section))throw Error('Preview and commit the Follow section again before saving; its path differs from the saved trail network.');
  }
  /** One save verifies each manifest and shard once and yields between sections so other requests keep moving. */
  async validateAll(sections:readonly ApproachFollowSection[]){
    const memo:SnapMemo={manifests:new Map(),shards:new Map(),prepared:new Map()};
    for(const section of sections){await this.validate(section,memo);await new Promise(resolve=>setImmediate(resolve));}
  }
  async freezePack(bounds:{west:number;south:number;east:number;north:number},sectorIds:string[],client:PoolClient,actor?:string):Promise<NationalPackApproachNetwork[]>{
    const current=await this.current(client);
    if(!current)throw new ApproachSnapError('MISSING_COVERAGE','The current pedestrian authoring network is unavailable');
    const workspace=this.climbing?await this.climbing.editorWorkspace(climbingActorCredential(actor??'')):undefined;
    if(workspace){
      if(sectorIds.some(id=>!workspace.places.some(p=>p.placeId===id&&p.kind==='SECTOR'&&p.lifecycle!=='ARCHIVED')))
        throw Error('Saved approach owners must be available active Sectors');
    }else if(sectorIds.length){
      const sectors=await client.query(`SELECT id FROM rockdev.development_place_containers
        WHERE id=ANY($1::uuid[]) AND kind='SECTOR' AND tombstoned_at IS NULL`,[sectorIds]);
      if(sectors.rowCount!==sectorIds.length)throw Error('Saved approach owners must be active Sectors');
    }
    const selections=new Map<string,{binding:{releaseId:string;manifestSha256:string};anchors:ApproachCoordinate[][]}>();
    selections.set(current.releaseId,{binding:current,anchors:[[[bounds.west,bounds.south],[bounds.east,bounds.north]]]});
    const rows=workspace?projectAccess([...workspace.access,...workspace.places.map(place=>place.record)]).approaches
      .filter(a=>a.owners.some(o=>sectorIds.includes(o.sectorId))).map(payload=>({payload})):(await client.query<{payload:unknown}>(`SELECT payload FROM rockdev.shared_approaches approach
      WHERE retired_at IS NULL AND EXISTS(SELECT 1 FROM rockdev.shared_approach_owners owner WHERE owner.approach_id=approach.id
        AND owner.retired_at IS NULL AND owner.sector_id=ANY($1::uuid[])) ORDER BY id LIMIT 129`,[sectorIds])).rows;
    if(rows.length>128)throw Error('Choose fewer Sectors to retain their complete approach coverage');
    for(const row of rows){const current=ApproachRecordV3Schema.safeParse(row.payload),approach=current.success?current.data:ApproachRecordSchema.parse(row.payload),used=new Set(approach.paths.flatMap(p=>p.segmentIds));
      for(const segment of approach.segments.filter(s=>used.has(s.segmentId)))for(const section of segment.sections)if(section.mode==='FOLLOW'){
        const saved=selections.get(section.network.releaseId);
        if(saved&&saved.binding.manifestSha256!==section.network.manifestSha256)throw Error('Saved approach release has conflicting digest evidence');
        if(saved)saved.anchors.push(section.anchors);else selections.set(section.network.releaseId,{binding:section.network,anchors:[section.anchors]});
      }
    }
    const result:NationalPackApproachNetwork[]=[];
    for(const {binding,anchors} of selections.values()){
      const {manifest}=await this.manifest(binding.releaseId,binding.manifestSha256,client);
      result.push({binding,manifest,role:binding.releaseId===current.releaseId?'CURRENT':'RETAINED',
        shardIds:[...new Set(anchors.flatMap(a=>approachNetworkShardsForAnchors(manifest,a).map(s=>s.shardId)))].sort()});
    }
    return result;
  }
}

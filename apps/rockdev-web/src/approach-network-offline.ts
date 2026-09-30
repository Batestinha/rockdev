import {ApproachSnapError,type NationalPackApproachNetwork,type ApproachNetworkManifest} from '@topomare/rockdev-contracts';

// Keep file slices lazy. Only the authoring worker decodes the selected shards;
// mounting a map must not allocate the whole network or expose authored records.
const networks=new Map<string,{manifest:ApproachNetworkManifest;files:Map<string,Blob>}>();
export function mountPortableApproachNetworks(selections:readonly NationalPackApproachNetwork[],files:ReadonlyMap<string,Blob>){
  for(const selection of selections){
    const key=selection.binding.manifestSha256,old=networks.get(key),shards=new Map(old?.files);
    for(const id of selection.shardIds){const descriptor=selection.manifest.shards.find(s=>s.shardId===id)!;
      const blob=files.get(descriptor.sha256);if(!blob)throw Error('Verified pack lacks its selected approach shard');shards.set(id,blob);}
    networks.set(key,{manifest:selection.manifest,files:shards});
  }
}
export function savedApproachNetwork(sha256:string){return networks.get(sha256)?.manifest;}
export function savedApproachShard(sha256:string,shardId:string){return networks.get(sha256)?.files.get(shardId);}
export function requireSavedApproachShard(sha256:string,shardId:string){
  const file=savedApproachShard(sha256,shardId);
  if(!file)throw new ApproachSnapError('MISSING_COVERAGE','Save network coverage for this area, or explicitly use Free.');
  return file;
}
export function clearPortableApproachNetworks(){networks.clear();}

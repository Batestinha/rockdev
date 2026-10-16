import {approachNetworkShardsForAnchors,type NationalMapPackManifest} from '@topomare/rockdev-contracts';
import type {RockdevOfflineWorkspace} from './offline-storage.js';
export function verifySavedApproachContext(manifest:NationalMapPackManifest,actorId:string,workspace?:RockdevOfflineWorkspace){
  if(manifest.schemaVersion<9)return;
  const sectors=manifest.plan.savedSectorContext!.sectorIds;if(!sectors.length)return;
  if((manifest.schemaVersion===9&&workspace?.schemaVersion!==13)||
    (manifest.schemaVersion>=10&&(workspace?.schemaVersion!==14&&workspace?.schemaVersion!==15))||
    (workspace?.schemaVersion!==13&&(workspace?.schemaVersion!==14&&workspace?.schemaVersion!==15))||workspace.snapshot.accountId!==actorId)
    throw new Error('Refresh and unlock this account’s saved workspace before installing its Sector approaches.');
  const hierarchy=new Set(workspace.placeHierarchy.places.filter(p=>p.kind==='SECTOR').map(p=>p.placeId));
  if(sectors.some(id=>!hierarchy.has(id)))throw new Error('Save all selected Sectors and their approach context first.');
  for(const approach of workspace.access.approaches.filter(a=>!a.retiredAt&&a.owners.some(o=>sectors.includes(o.sectorId)))){
    for(const owner of approach.owners)if(!workspace.access.ownerContext.some(c=>c.approachId===approach.approachId&&
      c.sectorId===owner.sectorId&&c.pathId===owner.pathId&&c.membershipRevision===owner.membershipRevision&&
      c.geometryRevision===approach.paths.find(p=>p.pathId===owner.pathId)?.geometryRevision))
      throw new Error('The encrypted workspace is missing affected owner context. Refresh saved places.');
    for(const segment of approach.segments)for(const section of segment.sections)if(section.mode==='FOLLOW'){
      const network=manifest.plan.approachNetworks?.find(n=>n.binding.releaseId===section.network.releaseId&&n.binding.manifestSha256===section.network.manifestSha256);
      if(!network||approachNetworkShardsForAnchors(network.manifest,section.anchors).some(s=>!network.shardIds.includes(s.shardId)))
        throw new Error('The map pack lacks coverage for a saved approach. Refresh the workspace and download that area again.');
    }
  }
}

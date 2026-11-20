import {RockdevOfflineWorkspaceManifestV16Schema,canonicalJson} from '@topomare/rockdev-contracts';
import {IncrementalSha256} from './sha256-incremental.js';
import {parseServerContract} from './server-contract.js';

export type OfflineWorkspaceV16=ReturnType<typeof RockdevOfflineWorkspaceManifestV16Schema.parse>;
export const OFFLINE_WORKSPACE_INTEGRITY_MESSAGE='Saved workspace integrity check failed. Retry the download.';

/** The national saved workspace (~18 MB of JSON, 11-20) as the server sent it: parsed, checked against its contract and its
 * snapshot digest (SHA-256 of the canonical JSON of the state). Runs in the vault worker (offline-vault-worker.ts) so a first visit never
 * freezes the page; the same function is the fallback where workers are unavailable. */
export function verifyOfflineWorkspaceV16(body:unknown):OfflineWorkspaceV16{
  const workspace=parseServerContract(RockdevOfflineWorkspaceManifestV16Schema,body,'offline workspace v16');
  const {snapshot,...state}=workspace;
  const digest=new IncrementalSha256().update(new TextEncoder().encode(canonicalJson(state))).digestHex();
  if(digest!==snapshot.stateSha256)throw new Error(OFFLINE_WORKSPACE_INTEGRITY_MESSAGE);
  return workspace;
}

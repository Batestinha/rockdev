import { NationalMapPackStatusSchema, type NationalMapPackStatus, type RockdevNationalMapCatalog } from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { verifyAndMountNationalMapPack, type MountedNationalMapPack } from "./offline-pmtiles.js";
import {bundleDirectory,installedBundles,publishBundle,resumeBundleDownload,storeBundleFile} from '@topomare/rockexplorer/map/offline-bundle-store';
import {verifySavedApproachContext} from './saved-approach-context.js';
import type {RockdevOfflineWorkspace} from './offline-storage.js';
import {removeNavigationDataset} from './navigation-storage.js';

/** Rockexplorer keeps the bundles on the device (part files, markers, resumable
 * ranges); Rockdev decides what a national map pack is and verifies it. */
const DIRECTORY = "rockdev-map-packs-v1";
const MUTATION_LOCK='rockdev-map-pack-mutations-v1';
const partName=(actorId:string,packId:string)=>`${actorId}-${packId}.part`;
const markerName=(actorId:string,packId:string)=>`${actorId}-${packId}.json`;

interface InstalledPack {
  actorId: string;
  packId: string;
  fileName: string;
  byteSize: number;
  sha256: string;
  catalogVersion: string;
  installedAt: string;
  navigationId?:string|undefined;
}

function isInstalledPack(value: unknown): value is InstalledPack {
  if (!value || typeof value !== "object") return false;
  const pack = value as Partial<InstalledPack>;
  return typeof pack.actorId === "string" && /^[a-f0-9-]{36}$/u.test(pack.actorId) &&
    typeof pack.packId === "string" && /^[a-f0-9-]{36}$/u.test(pack.packId) &&
    typeof pack.sha256 === "string" && /^[a-f0-9]{64}$/u.test(pack.sha256) &&
    pack.fileName === `rockdev-portugal-${pack.sha256}.rockdev-map-pack` &&
    typeof pack.byteSize === "number" && Number.isSafeInteger(pack.byteSize) && pack.byteSize > 0 &&
    typeof pack.catalogVersion === "string" && typeof pack.installedAt === "string"&&
    (pack.navigationId===undefined||/^[a-f0-9-]{36}$/u.test(pack.navigationId));
}

const directory=()=>bundleDirectory(DIRECTORY);

export async function installedMapPacks(actorId: string|undefined): Promise<InstalledPack[]> {
  return installedBundles(await directory(),(name,value):value is InstalledPack=>
    isInstalledPack(value)&&(actorId===undefined||value.actorId===actorId)&&name===markerName(value.actorId,value.packId));
}

export async function removeInstalledMapPack(packId: string, actorId: string): Promise<void> {
  return navigator.locks.request(MUTATION_LOCK,async()=>{
  const pack=(await installedMapPacks(actorId)).find(pack=>pack.packId===packId);
  if (!pack)
    throw new Error("This area is not installed for this account");
  const root = await directory();
  // Remove the commit marker first. Drafts and protected media use other storage.
  await root.removeEntry(markerName(actorId,packId));
  await root.removeEntry(partName(actorId,packId)).catch(() => undefined);
  if(pack.navigationId&&!(await installedMapPacks(undefined)).some(other=>other.navigationId===pack.navigationId))
    await removeNavigationDataset(pack.navigationId).catch(()=>undefined);
  });
}

export async function openInstalledMapPack(packId: string, actorId: string, catalog: RockdevNationalMapCatalog,workspace?:RockdevOfflineWorkspace): Promise<MountedNationalMapPack> {
  return navigator.locks.request(MUTATION_LOCK,async()=>{
  const pack = (await installedMapPacks(actorId)).find(item => item.packId === packId);
  if (!pack) throw new Error("This area is not installed");
  const file = await (await (await directory()).getFileHandle(partName(actorId,packId))).getFile();
  if (file.size !== pack.byteSize) throw new Error("The saved area is incomplete");
  const mounted = await verifyAndMountNationalMapPack(new File([file], pack.fileName), catalog,undefined,manifest=>verifySavedApproachContext(manifest,actorId,workspace));
  if (mounted.outerSha256 !== pack.sha256 || mounted.manifest.plan.packId !== packId)
    throw new Error("The saved area failed integrity verification");
  return mounted;
  });
}

export async function installMapPackFromFile(file: File, actorId: string, catalog: RockdevNationalMapCatalog,
  onProgress?: (done: number, total: number) => void,workspace?:RockdevOfflineWorkspace): Promise<MountedNationalMapPack> {
  return navigator.locks.request(MUTATION_LOCK,async()=>{
  const mounted = await verifyAndMountNationalMapPack(file, catalog, onProgress,manifest=>verifySavedApproachContext(manifest,actorId,workspace));
  const root = await directory();
  const packId = mounted.manifest.plan.packId;
  await storeBundleFile(root,partName(actorId,packId),file,onProgress);
  await publishBundle(root, markerName(actorId,packId), { actorId, packId, fileName: `rockdev-portugal-${mounted.outerSha256}.rockdev-map-pack`, byteSize: file.size,
    sha256: mounted.outerSha256, catalogVersion: catalog.catalogVersion, installedAt: new Date().toISOString(),navigationId:mounted.navigation?.id } satisfies InstalledPack);
  return mounted;
  });
}

export async function downloadAndInstallMapPack(input: NationalMapPackStatus, actorId: string, catalog: RockdevNationalMapCatalog,
  onProgress?: (done: number, total: number) => void,workspace?:RockdevOfflineWorkspace): Promise<MountedNationalMapPack> {
  return navigator.locks.request(MUTATION_LOCK,async()=>{
  const status = NationalMapPackStatusSchema.parse(input);
  if (status.state !== "READY" || !status.fileName || !status.sha256 ||
      (status.schemaVersion>=8 && status.catalogVersion !== catalog.catalogVersion))
    throw new Error("Refresh the ready area before saving it");
  const root = await directory();
  const url = `/v${status.schemaVersion}/rockdev/map-packs/${status.packId}/file`;
  const file = await resumeBundleDownload(root,partName(actorId,status.packId),status.byteSize,
    ({offset,end})=>apiRequest(url, { headers: { Range: `bytes=${offset}-${end}` }, cache: "no-store" }),onProgress);
  const named = new File([file], status.fileName, { type: "application/vnd.topomare.rockdev-map-pack" });
  const mounted = await verifyAndMountNationalMapPack(named, catalog, onProgress,manifest=>verifySavedApproachContext(manifest,actorId,workspace));
  if (mounted.outerSha256 !== status.sha256 || mounted.byteSize !== status.byteSize ||
      mounted.manifest.plan.packId !== status.packId) throw new Error("Downloaded area differs from its publication");
  await publishBundle(root, markerName(actorId,status.packId), { actorId, packId: status.packId, fileName: status.fileName, byteSize: status.byteSize,
    sha256: status.sha256, catalogVersion: catalog.catalogVersion, installedAt: new Date().toISOString(),navigationId:mounted.navigation?.id } satisfies InstalledPack);
  return mounted;
  });
}

export async function reopenInstalledMapPacks(actorId: string, catalog: RockdevNationalMapCatalog,
  onMounted: (pack: MountedNationalMapPack) => void,workspace?:RockdevOfflineWorkspace): Promise<number> {
  for (const pack of await installedMapPacks(actorId)) {
    try {
      onMounted(await openInstalledMapPack(pack.packId,actorId,catalog,workspace));
      return 1;
    } catch { /* Leave the installed record for repair or export. */ }
  }
  return 0;
}

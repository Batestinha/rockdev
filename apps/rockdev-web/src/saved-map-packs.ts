import { NationalMapPackStatusSchema, type NationalMapPackStatus, type RockdevNationalMapCatalog } from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";
import { verifyAndMountNationalMapPack, type MountedNationalMapPack } from "./offline-pmtiles.js";

import {verifySavedApproachContext} from './saved-approach-context.js';
import type {RockdevOfflineWorkspace} from './offline-storage.js';
import {removeNavigationDataset} from './navigation-storage.js';

const DIRECTORY = "rockdev-map-packs-v1";
const CHUNK_BYTES = 8 * 1024 * 1024;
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

async function directory(): Promise<FileSystemDirectoryHandle> {
  return (await navigator.storage.getDirectory()).getDirectoryHandle(DIRECTORY, { create: true });
}

async function exactBytes(response: Response, length: number): Promise<Uint8Array<ArrayBuffer>> {
  if (!response.body) throw new Error("Map download response has no body");
  const reader = response.body.getReader();
  const bytes = new Uint8Array(length);
  let used = 0;
  try {
    for (;;) {
      const part = await reader.read();
      if (part.done) break;
      if (used + part.value.byteLength > length) throw new Error("Map range exceeded its bound");
      bytes.set(part.value, used);
      used += part.value.byteLength;
    }
  } catch (error) { await reader.cancel().catch(() => undefined); throw error; }
  finally { reader.releaseLock(); }
  if (used !== length) throw new Error("Map range was truncated");
  return bytes;
}

export async function installedMapPacks(actorId: string|undefined): Promise<InstalledPack[]> {
  const root = await directory();
  const result: InstalledPack[] = [];
  for await (const [name, handle] of (root as FileSystemDirectoryHandle & {
    entries(): AsyncIterableIterator<[string, FileSystemHandle]>;
  }).entries()) {
    if (handle.kind !== "file" || !name.endsWith(".json")) continue;
    try {
      const file=await (handle as FileSystemFileHandle).getFile();if(file.size>65536)continue;
      const value: unknown = JSON.parse(await file.text());
      if (isInstalledPack(value) && (actorId===undefined||value.actorId === actorId) && name === markerName(value.actorId,value.packId)) result.push(value);
    } catch { /* An interrupted metadata write cannot publish a pack. */ }
  }
  return result.sort((a, b) => b.installedAt.localeCompare(a.installedAt));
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
  const handle = await root.getFileHandle(partName(actorId,packId), { create: true });
  const writable = await handle.createWritable();
  try {
    for (let offset = 0; offset < file.size; offset += CHUNK_BYTES) {
      await writable.write(file.slice(offset, Math.min(offset + CHUNK_BYTES, file.size)));
      onProgress?.(Math.min(offset + CHUNK_BYTES, file.size), file.size);
    }
    await writable.close();
  } catch (error) { await writable.abort(); throw error; }
  await publish(root, { actorId, packId, fileName: `rockdev-portugal-${mounted.outerSha256}.rockdev-map-pack`, byteSize: file.size,
    sha256: mounted.outerSha256, catalogVersion: catalog.catalogVersion, installedAt: new Date().toISOString(),navigationId:mounted.navigation?.id });
  return mounted;
  });
}

async function publish(root: FileSystemDirectoryHandle, pack: InstalledPack): Promise<void> {
  const handle = await root.getFileHandle(markerName(pack.actorId,pack.packId), { create: true });
  const writable = await handle.createWritable();
  try { await writable.write(JSON.stringify(pack)); await writable.close(); }
  catch (error) { await writable.abort(); throw error; }
}

export async function downloadAndInstallMapPack(input: NationalMapPackStatus, actorId: string, catalog: RockdevNationalMapCatalog,
  onProgress?: (done: number, total: number) => void,workspace?:RockdevOfflineWorkspace): Promise<MountedNationalMapPack> {
  return navigator.locks.request(MUTATION_LOCK,async()=>{
  const status = NationalMapPackStatusSchema.parse(input);
  if (status.state !== "READY" || !status.fileName || !status.sha256 ||
      (status.schemaVersion>=8 && status.catalogVersion !== catalog.catalogVersion))
    throw new Error("Refresh the ready area before saving it");
  const root = await directory();
  const handle = await root.getFileHandle(partName(actorId,status.packId), { create: true });
  let offset = (await handle.getFile()).size;
  if (offset > status.byteSize) throw new Error("The partial map is larger than the published area");
  const storage = await navigator.storage.estimate();
  if (storage.quota !== undefined && storage.usage !== undefined &&
      storage.quota - storage.usage < status.byteSize - offset)
    throw new Error("There is not enough browser storage to save this area");
  const url = `/v${status.schemaVersion}/rockdev/map-packs/${status.packId}/file`;
  while (offset < status.byteSize) {
    const end = Math.min(offset + CHUNK_BYTES, status.byteSize) - 1;
    const response = await apiRequest(url, { headers: { Range: `bytes=${offset}-${end}` }, cache: "no-store" });
    if (response.status !== 206 || response.headers.get("content-range") !== `bytes ${offset}-${end}/${status.byteSize}`)
      throw new Error("Map server did not return the requested resumable range");
    const bytes = await exactBytes(response, end - offset + 1);
    const writable = await handle.createWritable({ keepExistingData: true });
    try { await writable.seek(offset); await writable.write(bytes); await writable.close(); }
    catch (error) { await writable.abort(); throw error; }
    offset += bytes.byteLength;
    onProgress?.(offset, status.byteSize);
  }
  const file = await handle.getFile();
  const named = new File([file], status.fileName, { type: "application/vnd.topomare.rockdev-map-pack" });
  const mounted = await verifyAndMountNationalMapPack(named, catalog, onProgress,manifest=>verifySavedApproachContext(manifest,actorId,workspace));
  if (mounted.outerSha256 !== status.sha256 || mounted.byteSize !== status.byteSize ||
      mounted.manifest.plan.packId !== status.packId) throw new Error("Downloaded area differs from its publication");
  await publish(root, { actorId, packId: status.packId, fileName: status.fileName, byteSize: status.byteSize,
    sha256: status.sha256, catalogVersion: catalog.catalogVersion, installedAt: new Date().toISOString(),navigationId:mounted.navigation?.id });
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

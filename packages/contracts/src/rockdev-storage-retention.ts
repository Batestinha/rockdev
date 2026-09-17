import {z} from 'zod';
const relative=z.string().min(1).max(512).refine(p=>!p.startsWith('/')&&!p.includes('\\')&&!p.includes('\0')&&p.split('/').every(v=>v!==''&&v!=='.'&&v!=='..'),'A bounded relative path is required');
export const StorageScratchManifestSchema=z.object({
  files:z.array(z.object({path:relative,device:z.number().int().nonnegative(),inode:z.number().int().nonnegative(),
    size:z.number().int().nonnegative().max(64*1024**3),modified:z.number().nonnegative(),blocks:z.number().int().nonnegative()}).strict()).max(10000),
  directories:z.array(relative).max(10000),
}).strict();
export type StorageScratchManifest=z.infer<typeof StorageScratchManifestSchema>;
export const StorageScratchWorkSchema=z.object({jobId:z.string().uuid(),jobKey:z.string().regex(/^[a-f0-9]{64}$/u),
  authorized:z.object({operationId:z.string().uuid(),manifest:StorageScratchManifestSchema}).strict().nullable()}).strict();
export const StorageScratchQueueSchema=z.object({jobs:z.array(StorageScratchWorkSchema).max(16)}).strict();
export const StorageScratchAuthorizationSchema=z.object({jobId:z.string().uuid(),manifest:StorageScratchManifestSchema}).strict();
export const StorageRemovalReceiptSchema=z.object({operationId:z.string().uuid(),removedFiles:z.number().int().nonnegative(),
  reclaimedBytes:z.number().int().nonnegative(),missingFiles:z.number().int().nonnegative()}).strict();

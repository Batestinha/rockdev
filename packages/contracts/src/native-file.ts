/** Node-only entrypoint. Never imported by the browser contracts entrypoint. */
import { constants, type BigIntStats } from 'node:fs';
import { open, mkdir, rename, unlink, type FileHandle } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { VerifiedRawFileSchema, type RawFileIdentity, type VerifiedRawFile } from './raw-file-record.js';
export { VerifiedRawFileSchema, type RawFileIdentity, type VerifiedRawFile } from './raw-file-record.js';

export const RAW_CHUNK_BYTES = 64 * 1024 ** 2;
export function rawIdentity(s: BigIntStats): RawFileIdentity {
  return {device: String(s.dev), inode: String(s.ino), size: String(s.size),
    mtimeNs: String(s.mtimeNs), ctimeNs: String(s.ctimeNs), uid: Number(s.uid), mode: Number(s.mode)};
}
export function sameRawIdentity(a: RawFileIdentity, b: RawFileIdentity): boolean {
  return Object.keys(a).every(key => a[key as keyof RawFileIdentity] === b[key as keyof RawFileIdentity]);
}
export class RawFileHasher {
  private whole = createHash('sha256');
  private chunk = createHash('sha256');
  private pending = 0;
  readonly chunks: string[] = [];
  byteSize = 0;
  update(bytes: Buffer): void {
    this.whole.update(bytes); this.byteSize += bytes.length;
    for (let offset = 0; offset < bytes.length;) {
      const count = Math.min(RAW_CHUNK_BYTES - this.pending, bytes.length - offset);
      this.chunk.update(bytes.subarray(offset, offset + count)); this.pending += count; offset += count;
      if (this.pending === RAW_CHUNK_BYTES) {this.chunks.push(this.chunk.digest('hex')); this.chunk = createHash('sha256'); this.pending = 0;}
    }
  }
  finish(): {sha256: string; byteSize: number; chunks: string[]} {
    if (this.pending) this.chunks.push(this.chunk.digest('hex'));
    return {sha256: this.whole.digest('hex'), byteSize: this.byteSize, chunks: this.chunks};
  }
}
export async function readRawRecord(directory: string, sha256: string): Promise<VerifiedRawFile | undefined> {
  if (!/^[a-f0-9]{64}$/u.test(sha256)) throw Error('Invalid raw identity');
  let handle: FileHandle;
  try {handle = await open(join(directory, sha256 + '.json'), constants.O_RDONLY | constants.O_NOFOLLOW);}
  catch (error) {if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw error;}
  try {
    const s = await handle.stat();
    if (!s.isFile() || s.uid !== process.getuid?.() || s.mode & 0o077 || s.size > 96 * 1024) throw Error('Unsafe verification record');
    const record = VerifiedRawFileSchema.parse(JSON.parse(await handle.readFile('utf8')));
    if (record.sha256 !== sha256) throw Error('Verification record identity mismatch');
    return record;
  } finally {await handle.close();}
}
export async function saveRawRecord(directory: string, value: VerifiedRawFile): Promise<void> {
  const record = VerifiedRawFileSchema.parse(value);
  await mkdir(directory, {recursive: true, mode: 0o700});
  const dir = await open(directory, constants.O_RDONLY | constants.O_DIRECTORY | constants.O_NOFOLLOW);
  const temporary = join(directory, record.sha256 + '.' + randomUUID() + '.tmp');
  try {
    const s = await dir.stat();
    if (s.uid !== process.getuid?.() || s.mode & 0o077) throw Error('Unsafe verification directory');
    const file = await open(temporary, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
    try {await file.writeFile(JSON.stringify(record)); await file.sync();} finally {await file.close();}
    await rename(temporary, join(directory, record.sha256 + '.json')); await dir.sync();
  } finally {await dir.close(); await unlink(temporary).catch(e => {if (e.code !== 'ENOENT') throw e;});}
}
/** Verify legacy/changed bytes once, or reuse a record for this exact immutable inode. */
export async function verifyRawFile(path: string, expected: {sha256: string; byteSize: number}, options: {
  recordDirectories: string[]; writeDirectory?: string; requireReadOnly?: boolean;
  shouldYield?: () => boolean; onRead?: (bytes: number) => void;
}): Promise<{record: VerifiedRawFile; reused: boolean}> {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const stat = await handle.stat({bigint: true}), identity = rawIdentity(stat);
    if (!stat.isFile() || identity.uid !== process.getuid?.() || stat.size !== BigInt(expected.byteSize) ||
      options.requireReadOnly !== false && Boolean(stat.mode & 0o222n)) throw Error('Raw file identity differs from its receipt');
    for (const directory of options.recordDirectories) {
      const record = await readRawRecord(directory, expected.sha256);
      if (record?.byteSize === expected.byteSize && sameRawIdentity(record.identity, identity)) return {record, reused: true};
    }
    const hash = new RawFileHasher(), buffer = Buffer.allocUnsafe(1024 ** 2);
    for (let offset = 0; offset < expected.byteSize;) {
      if (options.shouldYield?.()) throw Object.assign(Error('Raw verification checkpoint required'), {code: 'WORK_YIELD'});
      const {bytesRead} = await handle.read(buffer, 0, Math.min(buffer.length, expected.byteSize - offset), offset);
      if (!bytesRead) throw Error('Raw file truncated during verification');
      hash.update(buffer.subarray(0, bytesRead)); offset += bytesRead; options.onRead?.(bytesRead);
    }
    const result = hash.finish();
    if (result.sha256 !== expected.sha256 || !sameRawIdentity(identity, rawIdentity(await handle.stat({bigint: true}))))
      throw Error('Raw checksum differs from its immutable receipt');
    const record = VerifiedRawFileSchema.parse({contract: 'topomare.rockdev.verified-raw-file.v1', ...result,
      identity, chunkBytes: RAW_CHUNK_BYTES, verifiedAt: new Date().toISOString()});
    if (options.writeDirectory) await saveRawRecord(options.writeDirectory, record);
    return {record, reused: false};
  } finally {await handle.close();}
}

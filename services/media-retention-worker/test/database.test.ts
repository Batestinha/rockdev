import { describe, expect, it, vi } from "vitest";
import { MediaRetentionDatabase } from "../src/database.js";
import type {MediaCleanupClaim} from '@topomare/rockdev-contracts';

const uuid=(n:number)=>`00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const protectedTarget={kind:'PROTECTED_OBJECT' as const,blobId:uuid(4),storageKey:`sha256/aa/${'a'.repeat(64)}`,
  sha256:'a'.repeat(64),byteSize:12,mimeType:'image/png' as const,width:4,height:3,verifiedAt:'2026-10-17T12:00:00.123+00:00'};
const stagedTarget={kind:'STAGED_UPLOAD' as const,uploadId:uuid(5),storageKey:`staged/rockdev/${uuid(5)}`,
  sha256:'a'.repeat(64),byteSize:12,mimeType:'image/png' as const,width:4,height:3,expiresAt:'2026-10-17T13:00:00.123+01:00',
  terminalState:'EXPIRED' as const,gatewayRejectionCode:null,gatewayRejectionReceipt:null,gatewayRejectionReceiptSha256:null};
const claimed=(target:MediaCleanupClaim['target']):MediaCleanupClaim=>({schemaVersion:1,cleanupRequestId:uuid(1),leaseToken:uuid(2),
  workerInstanceId:uuid(3),leaseExpiresAt:'2026-10-17T12:05:00.123456+00:00',targetBindingSha256:'b'.repeat(64),target});

describe("media retention database boundary", () => {
  it.each([protectedTarget,stagedTarget])('preserves the exact target instant across PostgreSQL JSON for $kind',async target=>{
    const claim=claimed(target),database=new MediaRetentionDatabase({query:vi.fn().mockResolvedValue({rows:[{claim}]})} as never);
    const result=await database.claim(uuid(3),60);
    const field=target.kind==='PROTECTED_OBJECT'?'verifiedAt':'expiresAt';
    expect(result).toEqual({...claim,target:{...target,[field]:'2026-10-17T12:00:00.123Z'}});
  });
  it.each([protectedTarget,stagedTarget])('never rounds away target precision for $kind',async target=>{
    const field=target.kind==='PROTECTED_OBJECT'?'verifiedAt':'expiresAt';
    const claim=claimed({...target,[field]:'2026-10-17T12:00:00.123001+00:00'});
    const database=new MediaRetentionDatabase({query:vi.fn().mockResolvedValue({rows:[{claim}]})} as never);
    await expect(database.claim(uuid(3),60)).rejects.toThrow('precision');
  });
  it("requires the database-side dedicated-role self-check", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ result: true }] });
    const database = new MediaRetentionDatabase({ query } as never);

    await expect(database.assertAccessBoundary()).resolves.toBeUndefined();
    expect(query).toHaveBeenCalledWith(
      "SELECT rockdev.assert_media_retention_worker_access() AS result",
    );
  });

  it("fails closed when the self-check does not return exact success", async () => {
    const query = vi.fn().mockResolvedValue({ rows: [{ result: false }] });
    const database = new MediaRetentionDatabase({ query } as never);

    await expect(database.assertAccessBoundary()).rejects.toThrow();
  });
});

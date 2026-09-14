import { createHash } from "node:crypto";
import { canonicalJson } from "@topomare/rockdev-contracts";
import type { PoolClient } from "pg";
import type { DatabasePool } from "../database.js";

export const discoveryDigest = (value: unknown): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
export function discoveryUuid(key: string): string {
  const b = createHash("sha256").update(key).digest().subarray(0,16);
  b[6] = (b[6]! & 15) | 80; b[8] = (b[8]! & 63) | 128;
  const h=b.toString("hex"); return `${h.slice(0,8)}-${h.slice(8,12)}-${h.slice(12,16)}-${h.slice(16,20)}-${h.slice(20)}`;
}
export class DiscoveryError extends Error {
  constructor(readonly code: string, message: string) { super(message); this.name="DiscoveryError"; }
}
export function discoveryFail(code: string, message: string): never { throw new DiscoveryError(code,message); }
export async function discoveryTransaction<T>(pool:DatabasePool,fn:(client:PoolClient)=>Promise<T>,client?:PoolClient):Promise<T> {
  if(client)return fn(client);
  const c=await pool.connect(); try { await c.query("BEGIN"); const v=await fn(c); await c.query("COMMIT"); return v; }
  catch(e) { await c.query("ROLLBACK").catch(()=>undefined); throw e; } finally { c.release(); }
}
export type DiscoveryDatabase = Pick<PoolClient,"query">;

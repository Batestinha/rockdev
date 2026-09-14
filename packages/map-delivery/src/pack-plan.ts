import { createHash } from "node:crypto";
import { canonicalJson, createNationalMapPackPlan, type GeographicSearchSnapshot, type NationalMapPackRequest, type NationalMapPackPlan, type RockdevMapCatalogV4 } from "@topomare/rockdev-contracts";

export const mapDigest = (value: unknown): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
export function planNationalMapPack(catalog: RockdevMapCatalogV4, input: NationalMapPackRequest, packId: string, createdAt: string, geographicSearch: GeographicSearchSnapshot): NationalMapPackPlan {
  return createNationalMapPackPlan(catalog, input, packId, createdAt, mapDigest, geographicSearch);
}

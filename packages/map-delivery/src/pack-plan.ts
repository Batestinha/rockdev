import { createHash } from "node:crypto";
import { canonicalJson, createNationalMapPackPlan, type FrozenPackImagery,type NationalPackApproachNetwork,type OfflineGeologyBinding, type GeographicSearchSnapshot,type MapLayerCatalog,type DiscoveryScanCoverage, type NationalMapPackRequest, type NationalMapPackPlan, type RockdevNationalMapCatalog } from "@topomare/rockdev-contracts";

export const mapDigest = (value: unknown): string => createHash("sha256").update(canonicalJson(value)).digest("hex");
export function planNationalMapPack(catalog: RockdevNationalMapCatalog, input: NationalMapPackRequest, packId: string, createdAt: string, geographicSearch: GeographicSearchSnapshot,mapLayers:MapLayerCatalog,scanCoverage:DiscoveryScanCoverage,geology?:OfflineGeologyBinding,networks?:NationalPackApproachNetwork[],imagery?:FrozenPackImagery): NationalMapPackPlan {
  return createNationalMapPackPlan(catalog, input, packId, createdAt, mapDigest, geographicSearch,mapLayers,scanCoverage,geology,networks,imagery);
}

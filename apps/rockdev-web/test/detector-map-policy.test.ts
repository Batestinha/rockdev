import type { DiscoveryMapMarker } from "@topomare/rockdev-contracts";
import { describe, expect, it } from "vitest";
import { detectorCandidatesGeoJson } from "../src/detector-map-policy.js";

const marker = (candidateKind: DiscoveryMapMarker["candidateKind"], status: DiscoveryMapMarker["status"], index: number): DiscoveryMapMarker => ({
  candidateId: `10000000-0000-4000-8000-00000000000${index}`, objectId: `20000000-0000-4000-8000-00000000000${index}`,
  location: { type: "Point", coordinates: [-9.1, 38.44] }, candidateKind, status,
  score: .7, modalities: ["LIDAR", "VISUAL"], geologicalDecision: "NO_VETO",
});
describe("discovery candidate map presentation", () => {
  it("shows all three object kinds with distinct glyphs and review states", () => {
    const candidates = [marker("BOULDER", "UNREVIEWED", 1), marker("CLIFF_TO_APRON", "NEGATIVE", 2), marker("LOW_CLIFF", "UNSURE", 3)];
    const collection = detectorCandidatesGeoJson(candidates, candidates[1]!.candidateId);
    expect(collection.features).toHaveLength(3);
    expect(new Set(collection.features.map(feature => feature.properties?.glyph)).size).toBe(3);
    expect(collection.features.map(feature => feature.properties?.selected)).toEqual([false,true,false]);
    expect(collection.features.map(feature => feature.properties?.color)).toEqual(["#faad14","#737373","#b37feb"]);
    expect(collection.features[0]!.properties).toMatchObject({score:.7,modalities:"LIDAR · VISUAL",geologicalDecision:"NO_VETO"});
    expect(detectorCandidatesGeoJson(candidates, undefined, false).features).toEqual([]);
  });
});

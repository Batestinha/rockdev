import { describe, expect, it } from "vitest";
import { prepareTuningEvidence, tuningSpatialPartition, validateTuningHoldout,
  type TuningEvidence, type TuningHierarchyNode, type TuningTruth } from "../src/index.js";

const ids = Array.from({ length: 6 }, (_, i) => `00000000-0000-4000-8000-${String(i + 1).padStart(12, "0")}`);
const hierarchy: TuningHierarchyNode[] = ids.map((id, i) => ({ id, parentId: i === 0 ? null : ids[i === 1 ? 0 : i < 4 ? 1 : 2]!,
  kind: i === 0 ? "REGION" : i === 1 ? "AREA" : "SECTOR", depth: i < 2 ? i : i < 4 ? 2 : 3,
  aggregateRevision: 1, geometryRevision: 1, lifecycle: "SCOUTED", tombstoned: false }));
const time = "2026-09-12T00:00:00.000Z", recorded = "2026-09-01T00:00:00.000Z";
const common = { recordedAt: recorded, observedAt: recorded, geometryCurrent: true, sourceCurrent: true,
  coveredBySource: true, coveringSectorIds: [ids[2]!, ids[4]!, ids[5]!], evidenceSha256: "a".repeat(64) };
function positive(id: string, x: number): TuningEvidence {
  return { ...common, id, point: [x, 0], kind: "BOULDER", epoch: 2, creationOrigin: "DIRECT",
    parentId: ids[2]!, archived: false, tombstoned: false };
}
function negative(id: string, x: number): TuningEvidence {
  return { ...common, id, point: [x, 0], kind: "NEGATIVE_REVIEW", candidateEpoch: 4, human: true, decisive: true };
}
const prepare = (evidence: TuningEvidence[], extra: Partial<Parameters<typeof prepareTuningEvidence>[0]> = {}) =>
  prepareTuningEvidence({ areaId: ids[1]!, cutoffAt: time, now: time, hierarchy, evidence, previous: null, ...extra });
const blocks = (partition: "TRAIN" | "HOLDOUT") => Array.from({ length: 100 }, (_, i) => i)
  .filter(i => tuningSpatialPartition(`${i}:0`) === partition);
function eligibleSet(): TuningEvidence[] {
  return ["TRAIN", "HOLDOUT"].flatMap(partition => blocks(partition as "TRAIN" | "HOLDOUT").slice(0, 3).flatMap(block =>
    Array.from({ length: 20 }, (_, i) => (i % 2 === 0 ? positive : negative)(`${block}-${i}`, block * 2_000 + 50 + i * 60))));
}

describe("current tuning evidence and confidence gates", () => {
  it("excludes entire mixed-label components, retired origins, invalid ancestry and stale/source/future evidence", () => {
    const evidence = [positive("chain-a", 0), positive("chain-b", 20), negative("chain-negative", 45),
      { ...positive("detector", 1_000), kind: "BOULDER" as const, creationOrigin: "DETECTOR" as const },
      { ...negative("old-review", 2_000), kind: "NEGATIVE_REVIEW" as const, candidateEpoch: 1 },
      { ...positive("invalid-parent", 3_000), kind: "BOULDER" as const, parentId: ids[0]! },
      { ...negative("stale", 4_000), sourceCurrent: false, geometryCurrent: false, coveredBySource: false,
        observedAt: "2026-09-13T00:00:00.000Z" },
      { ...positive("gone", 5_000), kind: "BOULDER" as const, point: null, archived: true, tombstoned: true },
    ] as TuningEvidence[];
    const result = prepare(evidence);
    expect(result.items).toEqual([]); expect(result.readiness.ready).toBe(false);
    expect(result.exclusions.filter(item => item.reasons.includes("CONFLICT_COMPONENT")).map(item => item.id))
      .toEqual(["chain-a", "chain-b", "chain-negative"]);
    expect(result.exclusions.find(item => item.id === "stale")!.reasons)
      .toEqual(["STALE_GEOMETRY", "SOURCE_MISMATCH", "OUTSIDE_COVERAGE", "POST_CUTOFF"]);
    expect(result.exclusions.find(item => item.id === "gone")!.reasons).toEqual(["ARCHIVED", "TOMBSTONED", "UNLOCATED"]);
    expect(prepare([...evidence].reverse())).toEqual(result);
  });

  it("uses deterministic deepest sectors, folds single-class locales and preserves the established spatial split and cadence", () => {
    const evidence = eligibleSet(), ready = prepare(evidence);
    expect(ready.readiness).toMatchObject({ ready: true, eligible: 120, positive: 60, negative: 60,
      trainingPositive: 30, trainingNegative: 30, holdoutPositive: 30, holdoutNegative: 30, holdoutBlocks: 3 });
    expect(new Set(ready.items.map(item => item.initialLocaleId))).toEqual(new Set([ids[4]]));
    const grouped = evidence.map(item => ({ ...item, coveringSectorIds: item.kind === "BOULDER" ? [ids[4]!] : [ids[3]!] }));
    expect(new Set(prepare(grouped).items.map(item => item.localeId))).toEqual(new Set([ids[1]]));
    const fallback = prepare(evidence.map(item => ({ ...item, coveringSectorIds: [] })));
    expect(new Set(fallback.items.map(item => item.localeId))).toEqual(new Set([ids[1]]));
    const orphan = evidence.map((item, index) => ({ ...item, coveringSectorIds: index === 0 ? [] : [ids[4]!] }));
    const folded = prepare(orphan), orphanPartition = folded.items.find(item => item.id === orphan[0]!.id)!.partition;
    expect(new Set(folded.items.filter(item => item.partition === orphanPartition).map(item => item.localeId))).toEqual(new Set([ids[1]]));
    const previous = { terminalAt: "2026-09-06T00:00:00.000Z", snapshotEvidenceIds: evidence.slice(0, 91).map(item => item.id) };
    expect(prepare(evidence, { previous }).readiness.reasons).toEqual(["INSUFFICIENT_NEW_EVIDENCE", "CADENCE_NOT_ELAPSED"]);
    expect(prepare(evidence, { previous: { ...previous, terminalAt: "2026-09-05T00:00:00.000Z", snapshotEvidenceIds: previous.snapshotEvidenceIds.slice(0, 90) } }).readiness.ready).toBe(true);
    expect(prepare(evidence.slice(1)).readiness.reasons).toContain("INSUFFICIENT_TOTAL");
    expect(() => prepare(evidence, { hierarchy: hierarchy.map(node => node.id === ids[0] ? { ...node, lifecycle: "ARCHIVED" } : node) })).toThrow("ancestry_stale");
    // Geography, labels and every frozen ancestor revision contribute to the digest.
    expect(prepare(evidence, { hierarchy: hierarchy.map(node => node.id === ids[0] ? { ...node, aggregateRevision: 2 } : node) }).evidenceSha256).not.toBe(ready.evidenceSha256);
  });

  it("gates paired holdout recall, false positives, confidence, count growth, freshness and failed shadows", () => {
    const holdout: TuningTruth[] = prepare(eligibleSet()).items.filter(item => item.partition === "HOLDOUT")
      .map(({ id, label, point, localeId, block }) => ({ id, label, point, localeId, block }));
    const positives = holdout.filter(item => item.label === "POSITIVE"), negatives = holdout.filter(item => item.label === "NEGATIVE");
    const predictions = (items: TuningTruth[]) => items.map(item => ({ id: item.id, point: item.point }));
    // Equal full-Area counts: unknown incumbent predictions are replaced by true detections.
    const oldPredictions = [...predictions(positives.filter((_, i) => i % 3 !== 0)), ...Array.from({ length: 10 }, (_, i) => ({ id: `unknown-${i}`, point: [-1_000 - i * 100, 0] as [number, number] }))];
    const base = { snapshotSha256: "a".repeat(64), expectedBasisSha256: "b".repeat(64), currentBasisSha256: "b".repeat(64), holdout,
      incumbent: { state: "COMPLETED" as const, predictions: oldPredictions }, challenger: { state: "COMPLETED" as const, predictions: predictions(positives) } };
    expect(validateTuningHoldout(base)).toMatchObject({ passed: true, reasons: [], metrics: { incumbentCandidateCount: 30, challengerCandidateCount: 30, candidateLimit: 33 } });
    expect(validateTuningHoldout({ ...base, currentBasisSha256: "c".repeat(64) }).reasons).toContain("STALE_BASIS");
    expect(validateTuningHoldout({ ...base, challenger: { state: "FAILED" } }).reasons).toEqual(["SHADOW_FAILED"]);
    const worsened = validateTuningHoldout({ ...base, challenger: { state: "COMPLETED", predictions: [...predictions(positives), ...predictions(negatives.slice(0, 1))] } });
    expect(worsened.reasons).toContain("CONFUSION_COUNTS_REGRESSED"); expect(worsened.reasons).toContain("PRECISION_REGRESSED");
    expect(validateTuningHoldout({ ...base, challenger: base.incumbent }).reasons).toEqual(["NO_STRICT_IMPROVEMENT", "CONFIDENCE_NOT_ESTABLISHED"]);
    expect(validateTuningHoldout({ ...base, challenger: { state: "COMPLETED", predictions: [...base.challenger.predictions,
      ...oldPredictions.filter(item => item.id.startsWith("unknown")).slice(0, 4)] } }).reasons).toContain("CANDIDATE_COUNT_EXCEEDED");
    const extra = (count: number) => Array.from({ length: count }, (_, i) => ({ id: `extra-${i}`, point: [-30_000 - i * 50, 2_000] as [number, number] }));
    const boundary = validateTuningHoldout({ ...base, incumbent: { state: "COMPLETED", predictions: [...oldPredictions, ...extra(70)] },
      challenger: { state: "COMPLETED", predictions: [...base.challenger.predictions, ...extra(81)] } });
    expect(boundary.metrics!.candidateLimit).toBe(110); expect(boundary.reasons).toContain("CANDIDATE_COUNT_EXCEEDED");
  });
});

import { createHash } from "node:crypto";
import { z } from "zod";
import { RockdevPlaceLifecycleSchema } from "@topomare/rockdev-contracts";
import { tuningDigest } from "./random.js";
import { TuningTruthSchema, type TuningTruth } from "./matching.js";

const Id = z.string().uuid();
const Instant = z.string().datetime({ offset: true });
const Revision = z.number().int().positive().safe();
export const TuningHierarchyNodeSchema = z.object({
  id: Id, parentId: Id.nullable(), kind: z.enum(["REGION", "AREA", "SECTOR"]),
  depth: z.number().int().min(0).max(31), aggregateRevision: Revision, geometryRevision: Revision,
  lifecycle: RockdevPlaceLifecycleSchema,
  tombstoned: z.boolean(),
}).strict();
export type TuningHierarchyNode = z.infer<typeof TuningHierarchyNodeSchema>;
const CommonEvidence = z.object({
  id: z.string().min(1).max(200), point: TuningTruthSchema.shape.point.nullable(),
  recordedAt: Instant, observedAt: Instant, geometryCurrent: z.boolean(),
  sourceCurrent: z.boolean(), coveredBySource: z.boolean(),
  // Derived by the API using the frozen, verified source and PostGIS footprints.
  coveringSectorIds: z.array(Id).max(10_000), evidenceSha256: z.string().regex(/^[a-f0-9]{64}$/u),
});
export const TuningEvidenceSchema = z.discriminatedUnion("kind", [
  CommonEvidence.extend({ kind: z.literal("BOULDER"), epoch: z.number().int(),
    creationOrigin: z.enum(["LEGACY", "DIRECT", "MERGIN", "DETECTOR"]), parentId: Id.nullable(),
    archived: z.boolean(), tombstoned: z.boolean(),
  }).strict(),
  CommonEvidence.extend({ kind: z.literal("NEGATIVE_REVIEW"), candidateEpoch: z.number().int(),
    human: z.boolean(), decisive: z.boolean(),
  }).strict(),
]);
export type TuningEvidence = z.infer<typeof TuningEvidenceSchema>;
export type TuningExclusionReason = "RETIRED_EPOCH" | "DETECTOR_ORIGIN" | "UNLOCATED" | "TOMBSTONED" |
  "ARCHIVED" | "INVALID_ANCESTRY" | "STALE_GEOMETRY" | "SOURCE_MISMATCH" | "OUTSIDE_COVERAGE" |
  "POST_CUTOFF" | "NOT_DECISIVE_HUMAN_NEGATIVE" | "CONFLICT_COMPONENT";
export interface TuningEvidenceExclusion { id: string; evidenceSha256: string; reasons: TuningExclusionReason[] }
export interface TuningSnapshotItem extends TuningTruth {
  partition: "TRAIN" | "HOLDOUT"; initialLocaleId: string; ancestryIds: string[]; evidenceSha256: string;
}
export interface TuningReadiness {
  ready: boolean; reasons: string[]; eligible: number; positive: number; negative: number;
  trainingPositive: number; trainingNegative: number; holdoutPositive: number; holdoutNegative: number;
  holdoutBlocks: number; newIdentities: number; nextEligibleAt: string | null;
}

/** Keep the established detector split, including the literal block spelling. */
export function tuningSpatialPartition(block: string): "TRAIN" | "HOLDOUT" {
  if (!/^-?[0-9]+:-?[0-9]+$/u.test(block)) throw new Error("tuning_spatial_block_invalid");
  return Number.parseInt(createHash("sha256").update(block).digest("hex").slice(0, 8), 16) % 3 === 2 ? "HOLDOUT" : "TRAIN";
}

export function prepareTuningEvidence(input: {
  areaId: string; cutoffAt: string; now: string; hierarchy: readonly TuningHierarchyNode[];
  evidence: readonly TuningEvidence[];
  previous: { terminalAt: string; snapshotEvidenceIds: readonly string[] } | null;
}): { items: TuningSnapshotItem[]; exclusions: TuningEvidenceExclusion[]; hierarchy: TuningHierarchyNode[];
  readiness: TuningReadiness; evidenceSha256: string } {
  const areaId = Id.parse(input.areaId), cutoff = Date.parse(Instant.parse(input.cutoffAt)), now = Date.parse(Instant.parse(input.now));
  if (cutoff > now) throw new Error("tuning_cutoff_in_future");
  const hierarchy = z.array(TuningHierarchyNodeSchema).min(2).max(10_000).parse(input.hierarchy).sort((a, b) => a.id < b.id ? -1 : 1);
  const nodes = new Map(hierarchy.map(node => [node.id, node]));
  if (nodes.size !== hierarchy.length || nodes.get(areaId)?.kind !== "AREA") throw new Error("tuning_hierarchy_invalid");
  function ancestry(id: string | null): TuningHierarchyNode[] | null {
    const result: TuningHierarchyNode[] = [], visited = new Set<string>();
    while (id !== null) {
      const node = nodes.get(id);
      if (!node || visited.has(id) || result.length > 31 || node.tombstoned || ["ARCHIVED", "BUSTED"].includes(node.lifecycle) ||
          (result.length > 0 && result.at(-1)!.depth !== node.depth + 1)) return null;
      visited.add(id); result.push(node); id = node.parentId;
    }
    return result.at(-1)?.kind === "REGION" && result.at(-1)?.depth === 0 ? result : null;
  }
  if (!ancestry(areaId)) throw new Error("tuning_area_ancestry_stale");
  const evidence = z.array(TuningEvidenceSchema).max(10_000).parse(input.evidence).sort((a, b) => a.id < b.id ? -1 : 1);
  if (new Set(evidence.map(item => item.id)).size !== evidence.length) throw new Error("tuning_duplicate_evidence_identity");
  const items: TuningSnapshotItem[] = [], exclusions: TuningEvidenceExclusion[] = [];
  for (const item of evidence) {
    const reasons: TuningExclusionReason[] = [];
    if (item.kind === "BOULDER") {
      if (item.epoch !== 2 || item.creationOrigin === "LEGACY") reasons.push("RETIRED_EPOCH");
      if (item.creationOrigin === "DETECTOR") reasons.push("DETECTOR_ORIGIN");
      if (item.archived) reasons.push("ARCHIVED");
      if (item.tombstoned) reasons.push("TOMBSTONED");
      if (nodes.get(item.parentId ?? "")?.kind !== "SECTOR" || !ancestry(item.parentId)?.some(node => node.id === areaId)) reasons.push("INVALID_ANCESTRY");
    } else {
      if (item.candidateEpoch !== 4) reasons.push("RETIRED_EPOCH");
      if (!item.human || !item.decisive) reasons.push("NOT_DECISIVE_HUMAN_NEGATIVE");
    }
    if (item.point === null) reasons.push("UNLOCATED");
    if (!item.geometryCurrent) reasons.push("STALE_GEOMETRY");
    if (!item.sourceCurrent) reasons.push("SOURCE_MISMATCH");
    if (!item.coveredBySource) reasons.push("OUTSIDE_COVERAGE");
    if (Date.parse(item.recordedAt) > cutoff || Date.parse(item.observedAt) > cutoff) reasons.push("POST_CUTOFF");
    if (reasons.length) { exclusions.push({ id: item.id, evidenceSha256: item.evidenceSha256, reasons }); continue; }
    const sector = item.coveringSectorIds.map(id => nodes.get(id)).filter((node): node is TuningHierarchyNode =>
      node?.kind === "SECTOR" && !!ancestry(node.id)?.some(parent => parent.id === areaId))
      .sort((a, b) => b.depth - a.depth || (a.id < b.id ? -1 : 1))[0];
    const localeId = sector?.id ?? areaId, point = item.point!;
    const block = `${Math.floor(point[0] / 2_000)}:${Math.floor(point[1] / 2_000)}`;
    items.push({ id: item.id, label: item.kind === "BOULDER" ? "POSITIVE" : "NEGATIVE", point,
      block, partition: tuningSpatialPartition(block), localeId, initialLocaleId: localeId,
      ancestryIds: ancestry(localeId)!.map(node => node.id), evidenceSha256: item.evidenceSha256 });
  }
  // Include same-class edges: every member of a connected mixed-label component
  // is excluded, even if only one of its members directly touches the other class.
  const parent = items.map((_, i) => i), masks: number[] = items.map(item => item.label === "POSITIVE" ? 1 : 2);
  const root = (i: number): number => { while (parent[i] !== i) { parent[i] = parent[parent[i]!]!; i = parent[i]!; } return i; };
  const grid = new Map<string, number[]>(); let edges = 0;
  for (const [index, item] of items.entries()) {
    const x = Math.floor(item.point[0] / 25), y = Math.floor(item.point[1] / 25);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) for (const other of grid.get(`${x + dx}:${y + dy}`) ?? []) {
      if (Math.hypot(item.point[0] - items[other]!.point[0], item.point[1] - items[other]!.point[1]) > 25) continue;
      if (++edges > 300_000) throw new Error("tuning_conflict_edge_capacity");
      const a = root(index), b = root(other); if (a !== b) { parent[b] = a; masks[a] = masks[a]! | masks[b]!; }
    }
    const key = `${x}:${y}`, cell = grid.get(key) ?? []; cell.push(index); grid.set(key, cell);
  }
  const eligible = items.filter((item, index) => {
    if (masks[root(index)] !== 3) return true;
    exclusions.push({ id: item.id, evidenceSha256: item.evidenceSha256, reasons: ["CONFLICT_COMPONENT"] }); return false;
  });
  // Partition-local folding keeps training grouping independent of holdout labels.
  for (const partition of ["TRAIN", "HOLDOUT"] as const) {
    const subset = eligible.filter(item => item.partition === partition);
    for (let level = 0; level <= 31; level++) {
      const counts = new Map<string, number>();
      for (const item of subset) counts.set(item.localeId, (counts.get(item.localeId) ?? 0) | (item.label === "POSITIVE" ? 1 : 2));
      const collapse = new Set([...counts].filter(([, mask]) => mask !== 3)
        .map(([id]) => id === areaId ? areaId : nodes.get(id)!.parentId!));
      if (!collapse.size) break;
      let changed = false;
      for (const item of subset) {
        // Folding a child merges its sibling strata at the parent as well.
        // Otherwise a single-class Area fallback could survive beside a mixed Sector.
        const target = ancestry(item.localeId)!.filter(node => collapse.has(node.id)).at(-1);
        if (target && target.id !== item.localeId) { item.localeId = target.id; changed = true; }
      }
      if (!changed) break;
    }
  }
  const count = (label: TuningTruth["label"], partition?: "TRAIN" | "HOLDOUT") =>
    eligible.filter(item => item.label === label && (!partition || item.partition === partition)).length;
  const previous = input.previous === null ? null : {
    terminalAt: Date.parse(Instant.parse(input.previous.terminalAt)), ids: new Set(z.array(z.string().min(1).max(200)).max(10_000).parse(input.previous.snapshotEvidenceIds)),
  };
  const readiness: TuningReadiness = { ready: false, reasons: [], eligible: eligible.length,
    positive: count("POSITIVE"), negative: count("NEGATIVE"), trainingPositive: count("POSITIVE", "TRAIN"), trainingNegative: count("NEGATIVE", "TRAIN"),
    holdoutPositive: count("POSITIVE", "HOLDOUT"), holdoutNegative: count("NEGATIVE", "HOLDOUT"),
    holdoutBlocks: new Set(eligible.filter(item => item.partition === "HOLDOUT").map(item => item.block)).size,
    newIdentities: eligible.filter(item => !previous?.ids.has(item.id)).length,
    nextEligibleAt: previous ? new Date(previous.terminalAt + 7 * 86_400_000).toISOString() : null };
  if (readiness.eligible < 120) readiness.reasons.push("INSUFFICIENT_TOTAL");
  if (Math.min(readiness.positive, readiness.negative) < 30) readiness.reasons.push("INSUFFICIENT_CLASSES");
  if (Math.min(readiness.trainingPositive, readiness.trainingNegative) < 20) readiness.reasons.push("INSUFFICIENT_TRAINING");
  if (Math.min(readiness.holdoutPositive, readiness.holdoutNegative) < 10) readiness.reasons.push("INSUFFICIENT_HOLDOUT");
  if (readiness.holdoutBlocks < 3) readiness.reasons.push("INSUFFICIENT_HOLDOUT_BLOCKS");
  if (readiness.holdoutBlocks > 2_048) readiness.reasons.push("HOLDOUT_BLOCK_CAPACITY");
  if (previous && readiness.newIdentities < 30) readiness.reasons.push("INSUFFICIENT_NEW_EVIDENCE");
  if (readiness.nextEligibleAt && now < Date.parse(readiness.nextEligibleAt)) readiness.reasons.push("CADENCE_NOT_ELAPSED");
  readiness.ready = readiness.reasons.length === 0;
  exclusions.sort((a, b) => a.id < b.id ? -1 : 1);
  const result = { items: eligible, exclusions, hierarchy };
  return { ...result, readiness, evidenceSha256: tuningDigest(result) };
}

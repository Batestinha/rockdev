import { z } from "zod";
import { tuningDigest } from "./random.js";

const Id = z.string().min(1).max(200);
const Metres = z.number().finite().min(-10_000_000).max(10_000_000);
const Point = z.tuple([Metres, Metres]);
export const TuningTruthSchema = z.object({
  id: Id, label: z.enum(["POSITIVE", "NEGATIVE"]), point: Point, localeId: Id, block: Id,
}).strict();
export const TuningPredictionSchema = z.object({ id: Id, point: Point }).strict();
export type TuningTruth = z.infer<typeof TuningTruthSchema>;
export type TuningPrediction = z.infer<typeof TuningPredictionSchema>;
export interface TuningMatch { truthId: string; predictionId: string; distanceMetres: number }
export interface TuningMatching {
  matches: TuningMatch[]; unknownPredictions: number; candidateSha256: string; matchingSha256: string;
}
const MAX_POINTS = 10_000, MAX_EDGES = 300_000, MAX_COMPONENT_NODES = 1_024;
const RADIUS = 25;
const compare = (a: string, b: string) => a < b ? -1 : a > b ? 1 : 0;

export function orderedTuningTruth(input: readonly TuningTruth[]): TuningTruth[] {
  const items = z.array(TuningTruthSchema).max(MAX_POINTS).parse(input).sort((a, b) => compare(a.id, b.id));
  unique(items);
  return items;
}
function unique(items: { id: string }[]): void {
  for (let i = 1; i < items.length; i++) {
    if (items[i - 1]!.id === items[i]!.id) throw new Error("tuning_duplicate_identity");
  }
}
interface Pair { p: number; t: number; distance: number }
interface Edge { to: number; reverse: number; capacity: number; cost: number }

/** Labels never affect matching. Each sparse spatial component receives an exact
 * min-cost maximum flow, allowing reassignment when greedy nearest matching fails. */
export function matchTuningPredictions(
  truthInput: readonly TuningTruth[], predictionInput: readonly TuningPrediction[],
): TuningMatching {
  const truth = orderedTuningTruth(truthInput);
  const predictions = z.array(TuningPredictionSchema).max(MAX_POINTS).parse(predictionInput)
    .sort((a, b) => compare(a.id, b.id));
  unique(predictions);
  const cells = new Map<string, number[]>();
  const cell = (point: [number, number]) => [Math.floor(point[0] / RADIUS), Math.floor(point[1] / RADIUS)] as const;
  truth.forEach((item, index) => {
    const [x, y] = cell(item.point), key = `${x}:${y}`;
    const group = cells.get(key) ?? []; group.push(index); cells.set(key, group);
  });
  const parents = Array.from({ length: truth.length + predictions.length }, (_, i) => i);
  const root = (input: number): number => {
    let current = input;
    while (parents[current] !== current) {
      parents[current] = parents[parents[current]!]!; current = parents[current]!;
    }
    return current;
  };
  const pairs: Pair[] = [];
  predictions.forEach((prediction, p) => {
    const [x, y] = cell(prediction.point);
    for (let dx = -1; dx <= 1; dx++) for (let dy = -1; dy <= 1; dy++) {
      for (const t of cells.get(`${x + dx}:${y + dy}`) ?? []) {
        const target = truth[t]!;
        const distance = Math.hypot(prediction.point[0] - target.point[0], prediction.point[1] - target.point[1]);
        if (distance > RADIUS) continue;
        if (pairs.length === MAX_EDGES) throw new Error("tuning_matching_capacity_exceeded");
        pairs.push({ p, t, distance });
        parents[root(p)] = root(predictions.length + t);
      }
    }
  });
  const components = new Map<number, Pair[]>();
  for (const pair of pairs) {
    const key = root(pair.p), group = components.get(key) ?? [];
    group.push(pair); components.set(key, group);
  }
  const matches: TuningMatch[] = [];
  for (const component of components.values()) {
    for (const pair of minimumCostComponent(component)) matches.push({
      truthId: truth[pair.t]!.id, predictionId: predictions[pair.p]!.id, distanceMetres: pair.distance,
    });
  }
  matches.sort((a, b) => compare(a.truthId, b.truthId) || compare(a.predictionId, b.predictionId));
  return { matches, unknownPredictions: predictions.length - matches.length,
    candidateSha256: tuningDigest(predictions), matchingSha256: tuningDigest(matches) };
}

function minimumCostComponent(pairs: Pair[]): Pair[] {
  const pIds = [...new Set(pairs.map(pair => pair.p))].sort((a, b) => a - b);
  const tIds = [...new Set(pairs.map(pair => pair.t))].sort((a, b) => a - b);
  if (pIds.length + tIds.length > MAX_COMPONENT_NODES) throw new Error("tuning_matching_capacity_exceeded");
  const pIndex = new Map(pIds.map((id, i) => [id, i + 1]));
  const tIndex = new Map(tIds.map((id, i) => [id, i + 1 + pIds.length]));
  const sink = pIds.length + tIds.length + 1;
  const graph: Edge[][] = Array.from({ length: sink + 1 }, () => []);
  const add = (from: number, to: number, cost: number): Edge => {
    const forward = { to, reverse: graph[to]!.length, capacity: 1, cost };
    graph[from]!.push(forward);
    graph[to]!.push({ to: from, reverse: graph[from]!.length - 1, capacity: 0, cost: -cost });
    return forward;
  };
  for (const index of pIndex.values()) add(0, index, 0);
  const bindings = pairs.sort((a, b) => a.p - b.p || a.t - b.t)
    .map(pair => ({ pair, edge: add(pIndex.get(pair.p)!, tIndex.get(pair.t)!, pair.distance) }));
  for (const index of tIndex.values()) add(index, sink, 0);
  const potential = new Float64Array(graph.length);
  while (true) {
    const distance = new Float64Array(graph.length).fill(Infinity);
    const previousNode = new Int32Array(graph.length).fill(-1), previousEdge = new Int32Array(graph.length).fill(-1);
    const heap = new DistanceHeap(); distance[0] = 0; heap.push(0, 0);
    for (let next = heap.pop(); next; next = heap.pop()) {
      const [cost, from] = next;
      if (cost !== distance[from]) continue;
      for (const [index, edge] of graph[from]!.entries()) {
        if (edge.capacity === 0) continue;
        const reduced = edge.cost + potential[from]! - potential[edge.to]!;
        // Potentials make residual costs nonnegative; clamp floating roundoff only.
        if (reduced < -1e-8) throw new Error("tuning_matching_cost_integrity");
        const candidate = cost + Math.max(0, reduced);
        if (candidate >= distance[edge.to]!) continue;
        distance[edge.to] = candidate; previousNode[edge.to] = from; previousEdge[edge.to] = index;
        heap.push(candidate, edge.to);
      }
    }
    if (!Number.isFinite(distance[sink])) break;
    for (let node = 0; node < graph.length; node++) if (Number.isFinite(distance[node])) potential[node] = potential[node]! + distance[node]!;
    for (let node = sink; node !== 0;) {
      const from = previousNode[node]!, edge = graph[from]![previousEdge[node]!]!;
      edge.capacity--; graph[node]![edge.reverse]!.capacity++; node = from;
    }
  }
  return bindings.filter(binding => binding.edge.capacity === 0).map(binding => binding.pair);
}

class DistanceHeap {
  private readonly items: [number, number][] = [];
  private before(a: [number, number], b: [number, number]): boolean { return a[0] < b[0] || (a[0] === b[0] && a[1] < b[1]); }
  push(distance: number, node: number): void {
    const item: [number, number] = [distance, node]; this.items.push(item);
    let i = this.items.length - 1;
    while (i > 0) {
      const parent = Math.floor((i - 1) / 2);
      if (!this.before(item, this.items[parent]!)) break;
      this.items[i] = this.items[parent]!; i = parent;
    }
    this.items[i] = item;
  }
  pop(): [number, number] | undefined {
    const first = this.items[0], last = this.items.pop();
    if (this.items.length === 0 || !last) return first;
    let i = 0;
    while (i * 2 + 1 < this.items.length) {
      let child = i * 2 + 1;
      if (child + 1 < this.items.length && this.before(this.items[child + 1]!, this.items[child]!)) child++;
      if (!this.before(this.items[child]!, last)) break;
      this.items[i] = this.items[child]!; i = child;
    }
    this.items[i] = last; return first;
  }
}

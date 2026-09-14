import type {
  RockdevCurrentTrailRoutingGraph,
} from "@topomare/rockdev-contracts";
import type { TrailRouteRequest, TrailRouteResult } from "./trail-navigation.js";

interface WorkerReply {
  id: string;
  ok: boolean;
  result?: unknown;
  error?: string;
}

export class TrailRoutingClient {
  private readonly worker = new Worker(
    new URL("./trail-routing-worker.ts", import.meta.url),
    { type: "module", name: "rockdev-trail-routing" },
  );
  private readonly pending = new Map<string, {
    resolve(value: unknown): void;
    reject(reason: Error): void;
  }>();

  constructor() {
    this.worker.onmessage = (event: MessageEvent<WorkerReply>) => {
      const operation = this.pending.get(event.data.id);
      if (!operation) return;
      this.pending.delete(event.data.id);
      if (event.data.ok) operation.resolve(event.data.result);
      else operation.reject(new Error(event.data.error ?? "trail routing worker failed"));
    };
    this.worker.onerror = () => {
      for (const operation of this.pending.values()) {
        operation.reject(new Error("trail routing worker stopped unexpectedly"));
      }
      this.pending.clear();
    };
  }

  async load(binding: RockdevCurrentTrailRoutingGraph): Promise<{
    graphVersion: string;
    nodes: number;
    edges: number;
    partitioned?: boolean;
  }> {
    if(binding.contract==="topomare.rockdev.trail-routing-graph.v2")return this.request({kind:"LOAD_SHARDS",binding}) as Promise<{graphVersion:string;nodes:number;edges:number;partitioned:true}>;
    return this.request({
      kind: "LOAD",
      url: binding.archiveUrl,
      expectedSha256: binding.archiveSha256,
      maximumBytes: Math.min(67_108_864, binding.archiveByteSize),
    }) as Promise<{ graphVersion: string; nodes: number; edges: number }>;
  }

  async route(request: TrailRouteRequest): Promise<TrailRouteResult> {
    return this.request({ kind: "ROUTE", request }) as Promise<TrailRouteResult>;
  }

  close(): void {
    this.worker.terminate();
    for (const operation of this.pending.values()) {
      operation.reject(new Error("trail routing worker was closed"));
    }
    this.pending.clear();
  }

  private request(message: Record<string, unknown>): Promise<unknown> {
    const id = crypto.randomUUID();
    return new Promise((resolve, reject) => {
      this.pending.set(id, { resolve, reject });
      this.worker.postMessage({ id, ...message });
    });
  }
}

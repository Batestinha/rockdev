import { mountedRoutingResponse } from "./portable-map-registry.js";
/// <reference lib="webworker" />

import {
  decodeRockdevTrailRoutingGraph,
  RockdevTrailRoutingGraphV2Schema,
  type RockdevTrailRoutingGraphV2,
  type RockdevTrailRoutingGraphDocumentV1,
} from "@topomare/rockdev-contracts";
import { routeTrailGraph, type TrailRouteRequest } from "./trail-navigation.js";
import {mergeRoutingGraphs,selectRoutingShards} from "./trail-routing-shards.js";
import {retainRoutingBytes} from "./routing-cache.js";

let graph: RockdevTrailRoutingGraphDocumentV1 | undefined;
let shards:RockdevTrailRoutingGraphV2|undefined;
const ROUTING_CACHE = "topomare-rockdev-public-routing-v1";

async function sha256(bytes: Uint8Array): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", bytes as BufferSource);
  return [...new Uint8Array(digest)].map((value) => value.toString(16).padStart(2, "0")).join("");
}

async function boundedResponseBytes(response: Response, maximumBytes: number): Promise<Uint8Array> {
  const declaredLength = Number(response.headers.get("content-length") ?? "0");
  if (declaredLength > maximumBytes) throw new Error("trail graph exceeds its byte bound");
  if (!response.body) throw new Error("trail graph response has no body");
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let byteSize = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      byteSize += next.value.byteLength;
      if (byteSize > maximumBytes) throw new Error("trail graph exceeds its byte bound");
      chunks.push(next.value);
    }
  } catch (error) {
    await reader.cancel().catch(() => undefined);
    throw error;
  }
  const result = new Uint8Array(byteSize);
  let offset = 0;
  for (const chunk of chunks) {
    result.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return result;
}

async function loadVerifiedGraphBytes(input: {
  url: string;
  expectedSha256: string;
  maximumBytes: number;
}): Promise<Uint8Array> {
  let cache: Cache | undefined;
  try {
    cache = typeof caches === "undefined" ? undefined : await caches.open(ROUTING_CACHE);
  } catch {
    // CacheStorage can be unavailable in private browsing. Routing still works
    // online for this session after digest verification.
  }
  let response: Response | undefined;
  try {
    response = typeof caches === "undefined" ? undefined : await mountedRoutingResponse(input.url);
    response ??= await cache?.match(input.url);
  } catch { response = undefined; }
  let fromCache = response !== undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
    if (!response) {
      const controller = new AbortController();
      timeout = setTimeout(() => controller.abort(), 30_000);
      response = await fetch(input.url, {
          redirect: "error", cache: "no-store", signal: controller.signal,
        });
      fromCache = false;
    }
    if (!response.ok) throw new Error(`trail graph request failed (${response.status})`);
    const bytes = await boundedResponseBytes(response, input.maximumBytes);
    if (await sha256(bytes) === input.expectedSha256) {
      if(cache)await retainRoutingBytes(cache,input.url,bytes).catch(()=>undefined);
      return bytes;
    }
    if (!fromCache) throw new Error("trail graph digest does not match the map catalog");
    await cache?.delete(input.url).catch(() => undefined);
    response = undefined;
    } finally { clearTimeout(timeout); }
  }
  throw new Error("trail graph digest does not match the map catalog");
}

self.onmessage = (event: MessageEvent<{
  id: string;
  kind: "LOAD";
  url: string;
  expectedSha256: string;
  maximumBytes: number;
} | {
  id:string;kind:"LOAD_SHARDS";binding:RockdevTrailRoutingGraphV2;
} | {
  id: string;
  kind: "ROUTE";
  request: TrailRouteRequest;
}>) => {
  void (async () => {
    try {
      if(event.data.kind==="LOAD_SHARDS") {
        shards=RockdevTrailRoutingGraphV2Schema.parse(event.data.binding);graph=undefined;
        self.postMessage({id:event.data.id,ok:true,result:{graphVersion:shards.graphVersion,nodes:0,edges:0,partitioned:true}});
      } else if (event.data.kind === "LOAD") {
        shards=undefined;
        const bytes = await loadVerifiedGraphBytes(event.data);
        graph = decodeRockdevTrailRoutingGraph(bytes, event.data.maximumBytes);
        self.postMessage({ id: event.data.id, ok: true, result: {
          graphVersion: graph.graphVersion,
          nodes: graph.nodes.length,
          edges: graph.edges.length,
        } });
      } else {
        if(shards) {
          const selected=selectRoutingShards(shards,event.data.request),parts:RockdevTrailRoutingGraphDocumentV1[]=[];
          for(const part of selected) {
            const bytes=await loadVerifiedGraphBytes({url:part.archiveUrl,expectedSha256:part.archiveSha256,maximumBytes:part.archiveByteSize});
            const decoded=decodeRockdevTrailRoutingGraph(bytes,part.archiveByteSize);
            if(decoded.graphVersion!==shards.graphVersion||decoded.sourceSnapshot!==shards.sourceSnapshot)throw new Error("Routing source changed; refresh the map catalog");
            parts.push(decoded);
          }
          const regional=mergeRoutingGraphs(parts);
          self.postMessage({id:event.data.id,ok:true,result:routeTrailGraph(regional,event.data.request)});
          return;
        }
        if (!graph) throw new Error("trail graph is not loaded");
        self.postMessage({ id: event.data.id, ok: true, result: routeTrailGraph(graph, event.data.request) });
      }
    } catch (error) {
      self.postMessage({
        id: event.data.id,
        ok: false,
        error: error instanceof Error ? error.message : "trail routing failed",
      });
    }
  })();
};

export {};

/// <reference lib="webworker" />

import {
  decodeRockdevTrailRoutingGraph,
  type RockdevTrailRoutingGraphDocumentV1,
} from "@topomare/rockdev-contracts";
import { routeTrailGraph, type TrailRouteRequest } from "./trail-navigation.js";

let graph: RockdevTrailRoutingGraphDocumentV1 | undefined;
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
  try { response = await cache?.match(input.url); } catch { response = undefined; }
  let fromCache = response !== undefined;
  for (let attempt = 0; attempt < 2; attempt += 1) {
    if (!response) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), 30_000);
      try {
        response = await fetch(input.url, {
          redirect: "error", cache: "no-store", signal: controller.signal,
        });
      } finally { clearTimeout(timeout); }
      fromCache = false;
    }
    if (!response.ok) throw new Error(`trail graph request failed (${response.status})`);
    const bytes = await boundedResponseBytes(response, input.maximumBytes);
    if (await sha256(bytes) === input.expectedSha256) {
      if (!fromCache) {
        await cache?.put(input.url, new Response(Uint8Array.from(bytes).buffer, {
          status: 200,
          headers: {
            "content-type": "application/x-protobuf",
            "content-length": String(bytes.byteLength),
            "cache-control": "public, max-age=31536000, immutable",
          },
        })).catch(() => undefined);
      }
      return bytes;
    }
    if (!fromCache) throw new Error("trail graph digest does not match the map catalog");
    await cache?.delete(input.url).catch(() => undefined);
    response = undefined;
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
  id: string;
  kind: "ROUTE";
  request: TrailRouteRequest;
}>) => {
  void (async () => {
    try {
      if (event.data.kind === "LOAD") {
        const bytes = await loadVerifiedGraphBytes(event.data);
        graph = decodeRockdevTrailRoutingGraph(bytes, event.data.maximumBytes);
        self.postMessage({ id: event.data.id, ok: true, result: {
          graphVersion: graph.graphVersion,
          nodes: graph.nodes.length,
          edges: graph.edges.length,
        } });
      } else {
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

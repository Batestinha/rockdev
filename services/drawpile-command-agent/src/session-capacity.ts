import { z } from "zod";
import type { EditorActivityConfig } from "./editor-activity.js";

export const DrawpileSessionCapacitySchema = z.coerce.number().int().min(25).max(256).default(128);
const Policy = z.object({ sessionCountLimit: z.number().int().min(1).max(65_535) }).passthrough();

// Persistent photo sessions retain drawing history after test places or working
// areas are archived. Keep a bounded capacity and preserve every existing session.
export async function ensureDrawpileSessionCapacity(
  config: Pick<EditorActivityConfig, "adminOrigin" | "adminAuthorization" | "timeoutMs">,
  requested: number,
  fetchImplementation: typeof fetch = fetch,
): Promise<{ previous: number; current: number; changed: boolean }> {
  const minimum = DrawpileSessionCapacitySchema.parse(requested);
  const request = async (method: "GET" | "PUT") => {
    const response = await fetchImplementation(`${config.adminOrigin}/api/server`, {
      method, redirect: "error", signal: AbortSignal.timeout(config.timeoutMs),
      headers: { authorization: config.adminAuthorization, accept: "application/json",
        ...(method === "PUT" ? { "content-type": "application/json" } : {}) },
      ...(method === "PUT" ? { body: JSON.stringify({ sessionCountLimit: minimum }) } : {}),
    });
    if (!response.ok || !response.body) {
      await response.body?.cancel();
      throw new Error("Drawpile session capacity response is unavailable");
    }
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let length = 0;
    try {
      for (;;) {
        const chunk = await reader.read();
        if (chunk.done) break;
        length += chunk.value.byteLength;
        if (length > 65_536) throw new Error("Drawpile session capacity response exceeds its limit");
        chunks.push(chunk.value);
      }
      return Policy.parse(JSON.parse(Buffer.concat(chunks).toString("utf8"))).sessionCountLimit;
    } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  };
  const previous = await request("GET");
  if (previous >= minimum) return { previous, current: previous, changed: false };
  if (await request("PUT") !== minimum || await request("GET") !== minimum) {
    throw new Error("Drawpile session capacity did not persist");
  }
  return { previous, current: minimum, changed: true };
}

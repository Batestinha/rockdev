import {
  RockdevDrawpileIdentityPageSchema, RockdevDrawpileIdentityQuerySchema,
  RockdevDrawpileIdentityProvisionResponseSchema, UuidSchema,
} from "@topomare/rockdev-contracts";
import { apiRequest } from "@topomare/rockdev-web-ui";
import type { z } from "zod";

const path = "/v1/rockdev/drawpile-identities";
async function json(url: string, init: RequestInit = {}): Promise<unknown> {
  const deadline = AbortSignal.timeout(30_000);
  const response = await apiRequest(url, { ...init, cache: "no-store", redirect: "error",
    signal: init.signal ? AbortSignal.any([init.signal, deadline]) : deadline });
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Drawpile identity response is empty");
  const decoder = new TextDecoder("utf-8", { fatal: true });
  let size = 0, text = "";
  try {
    for (;;) {
      const part = await reader.read(); if (part.done) break;
      size += part.value.byteLength;
      if (size > 262_144) throw new Error("Drawpile identity response exceeds its size limit");
      text += decoder.decode(part.value, { stream: true });
    }
    text += decoder.decode();
  } finally { await reader.cancel().catch(() => undefined); reader.releaseLock(); }
  if (!response.ok) throw new Error(response.status === 404 ? "Drawpile identity administration is not configured."
    : response.status === 401 || response.status === 403 ? "A current authorized browser session is required."
    : `Drawpile identity request failed (${response.status}).`);
  return JSON.parse(text) as unknown;
}

export async function listDrawpileIdentities(input: z.input<typeof RockdevDrawpileIdentityQuerySchema> = {}, signal?: AbortSignal) {
  const query = RockdevDrawpileIdentityQuerySchema.parse(input);
  const parameters = new URLSearchParams();
  for (const [key, value] of Object.entries(query)) if (value !== undefined) parameters.set(key, String(value));
  const result = RockdevDrawpileIdentityPageSchema.parse(await json(`${path}?${parameters}`, signal ? { signal } : {}));
  if (result.identities.length > query.limit || result.identities.some(row => row.userId === query.beforeUserId ||
    (!row.userId.includes(query.q) && !row.alias.includes(query.q))) ||
    new Set(result.identities.map(row => row.userId)).size !== result.identities.length ||
    (result.nextUserId !== null && result.nextUserId !== result.identities.at(-1)?.userId)) {
    throw new Error("Identity page does not match the requested filter or cursor");
  }
  return result;
}

export async function provisionDrawpileIdentity(userId: string) {
  const target = UuidSchema.parse(userId);
  const result = RockdevDrawpileIdentityProvisionResponseSchema.parse(await json(`${path}/${target}`, {
    method: "POST", headers: { "content-type": "application/json" }, body: "{}",
  }));
  if (result.userId !== target) throw new Error("Drawpile identity acknowledgement belongs to another user");
  return result;
}

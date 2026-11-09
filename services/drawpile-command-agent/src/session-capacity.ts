import { z } from "zod";
import type { EditorActivityConfig } from "./editor-activity.js";

export const MAXIMUM_RETAINED_SESSIONS = 4_096;
export const DrawpileSessionCapacitySchema = z.coerce.number().int().min(25).max(MAXIMUM_RETAINED_SESSIONS).default(1_024);
const Policy = z.object({ sessionCountLimit: z.number().int().min(1).max(65_535) }).passthrough();

class RetryableSessionCapacityError extends Error {}

export interface DrawpileSessionCapacityRetryOptions {
  timeoutMs?: number;
  initialDelayMs?: number;
  maximumDelayMs?: number;
  maximumAttempts?: number;
  signal?: AbortSignal;
  now?: () => number;
  pause?: (milliseconds: number, signal?: AbortSignal) => Promise<void>;
}

// One persistent Drawpile session exists per provisioned photo drawing. When a
// photo or its drawing is archived (replaced version, deleted or cancelled
// replacement photo, archived topo), Rockdev retires that live session through
// the server's web-admin API once every revision is delivered
// (drawpile.document.retire, migration 399). Drawing documents, lines,
// contributions and revisions stay in the database. Keep a bounded capacity for
// the sessions of active photos; never delete session files outside the server.
export async function ensureDrawpileSessionCapacity(
  config: Pick<EditorActivityConfig, "adminOrigin" | "adminAuthorization" | "timeoutMs">,
  requested: number,
  fetchImplementation: typeof fetch = fetch,
  signal?: AbortSignal,
): Promise<{ previous: number; current: number; changed: boolean }> {
  const minimum = DrawpileSessionCapacitySchema.parse(requested);
  const request = async (method: "GET" | "PUT") => {
    const timeoutSignal = AbortSignal.timeout(config.timeoutMs);
    const response = await fetchImplementation(`${config.adminOrigin}/api/server`, {
      method, redirect: "error", signal: signal ? AbortSignal.any([signal, timeoutSignal]) : timeoutSignal,
      headers: { authorization: config.adminAuthorization, accept: "application/json",
        ...(method === "PUT" ? { "content-type": "application/json" } : {}) },
      ...(method === "PUT" ? { body: JSON.stringify({ sessionCountLimit: minimum }) } : {}),
    });
    if (!response.ok) {
      await response.body?.cancel();
      if ([502, 503, 504].includes(response.status)) {
        throw new RetryableSessionCapacityError(`Drawpile session capacity is not ready (${response.status})`);
      }
      throw new Error(`Drawpile session capacity request was rejected (${response.status})`);
    }
    if (!response.body) throw new Error("Drawpile session capacity response has no body");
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

export async function waitForDrawpileSessionCapacity(
  config: Pick<EditorActivityConfig, "adminOrigin" | "adminAuthorization" | "timeoutMs">,
  requested: number,
  fetchImplementation: typeof fetch = fetch,
  options: DrawpileSessionCapacityRetryOptions = {},
): Promise<{ previous: number; current: number; changed: boolean }> {
  const timeoutMs = options.timeoutMs ?? 10_000;
  const initialDelayMs = options.initialDelayMs ?? 250;
  const maximumDelayMs = options.maximumDelayMs ?? 1_000;
  const maximumAttempts = options.maximumAttempts ?? 20;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 100 || timeoutMs > 30_000 ||
      !Number.isSafeInteger(initialDelayMs) || initialDelayMs < 1 || initialDelayMs > 5_000 ||
      !Number.isSafeInteger(maximumDelayMs) || maximumDelayMs < initialDelayMs || maximumDelayMs > 5_000 ||
      !Number.isSafeInteger(maximumAttempts) || maximumAttempts < 1 || maximumAttempts > 100) {
    throw new Error("Drawpile session capacity startup retry configuration is invalid");
  }
  const now = options.now ?? (() => performance.now());
  const pause = options.pause ?? interruptiblePause;
  const deadline = now() + timeoutMs;
  let delayMs = initialDelayMs;
  let lastError: unknown;
  for (let attempt = 1; attempt <= maximumAttempts; attempt += 1) {
    throwIfAborted(options.signal);
    const remainingMs = deadline - now();
    if (remainingMs <= 0) break;
    const attemptTimeout = AbortSignal.timeout(Math.max(1, Math.floor(Math.min(config.timeoutMs, remainingMs))));
    const attemptSignal = options.signal ? AbortSignal.any([options.signal, attemptTimeout]) : attemptTimeout;
    try {
      return await ensureDrawpileSessionCapacity(config, requested, fetchImplementation, attemptSignal);
    } catch (error) {
      throwIfAborted(options.signal);
      if (!isRetryableStartupError(error)) throw error;
      lastError = error;
    }
    const afterAttemptMs = deadline - now();
    if (attempt === maximumAttempts || afterAttemptMs <= 0) break;
    await pause(Math.min(delayMs, afterAttemptMs), options.signal);
    throwIfAborted(options.signal);
    delayMs = Math.min(maximumDelayMs, delayMs * 2);
  }
  throw new Error("Drawpile session capacity is unavailable after the bounded startup wait", { cause: lastError });
}

function isRetryableStartupError(error: unknown): boolean {
  if (error instanceof RetryableSessionCapacityError || error instanceof TypeError) return true;
  return error instanceof DOMException && error.name === "TimeoutError";
}

function throwIfAborted(signal?: AbortSignal): void {
  if (signal?.aborted) throw signal.reason;
}

function interruptiblePause(milliseconds: number, signal?: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { reject(signal.reason); return; }
    const timer = setTimeout(done, milliseconds);
    signal?.addEventListener("abort", aborted, { once: true });
    function done(): void {
      signal?.removeEventListener("abort", aborted);
      resolve();
    }
    function aborted(): void {
      clearTimeout(timer);
      reject(signal?.reason);
    }
  });
}

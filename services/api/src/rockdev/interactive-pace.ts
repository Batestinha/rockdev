import { readFile } from "node:fs/promises";

/**
 * Background work runs freely while nobody uses the apps and yields while someone does
 * (user rule, 2026-11-09). The host's interactive-priority guard publishes that state in
 * /run/topomare/workload-summary/interactive-priority.json
 * (schema topomare.interactive-priority.v1). A missing, unreadable, malformed or stale file
 * reads as "unknown", and callers treat unknown like idle, so a broken guard never stalls work.
 */
export type InteractiveState = "interactive" | "idle" | "unknown";

const SCHEMA = "topomare.interactive-priority.v1";
// The guard rewrites the file every few seconds; anything older means the guard is not running.
export const INTERACTIVE_STATE_MAX_AGE_MS = 120_000;

export async function readInteractiveState(file: string | undefined, now = Date.now(),
  read: (path: string) => Promise<string> = (path) => readFile(path, "utf8")): Promise<InteractiveState> {
  if (!file) return "unknown";
  try {
    const value = JSON.parse(await read(file)) as { schemaVersion?: unknown; state?: unknown; observedAt?: unknown };
    if (value.schemaVersion !== SCHEMA || typeof value.observedAt !== "string") return "unknown";
    const observedAt = Date.parse(value.observedAt);
    if (!Number.isFinite(observedAt) || now - observedAt > INTERACTIVE_STATE_MAX_AGE_MS || observedAt - now > 60_000)
      return "unknown";
    return value.state === "interactive" ? "interactive" : value.state === "idle" ? "idle" : "unknown";
  } catch {
    return "unknown";
  }
}

/**
 * Whether a background echo verification may run now: always while idle (or unknown), and at
 * most once per `interactiveIntervalMs` while someone is using the apps.
 */
export function echoAllowed(state: InteractiveState, lastEchoAt: number, interactiveIntervalMs: number,
  now = Date.now()): boolean {
  return state !== "interactive" || now - lastEchoAt >= interactiveIntervalMs;
}

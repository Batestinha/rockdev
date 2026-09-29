import { z } from "zod";

/** Reserve shutdown time inside the scheduler's existing, bounded admission. */
export function mapPackQuantumMilliseconds(value: string | undefined): number {
  if (value === undefined) return 0;
  const seconds = z.coerce.number().int().min(1).max(86400).parse(value);
  return Math.max(0, Math.min(780, seconds) * 1000 - 60000);
}

/** Every runOnce retains its own lock, durable checkpoint and recovery receipt. */
export async function runMapPackQuantum(worker: { runOnce: () => Promise<boolean> }, options: {
  milliseconds: number;
  stopped: () => boolean;
  afterStep: () => Promise<void>;
  now?: () => number;
}): Promise<number> {
  const now = options.now ?? (() => performance.now());
  const started = now();
  let steps = 0;
  while (!options.stopped() && steps < 64 && (steps === 0 || now() - started < options.milliseconds)) {
    const worked = await worker.runOnce();
    steps++;
    await options.afterStep();
    if (!worked) break;
  }
  return steps;
}

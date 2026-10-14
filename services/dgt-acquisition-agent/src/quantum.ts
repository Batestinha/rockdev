import { z } from "zod";

/** Use the existing scheduler admission, reserving a minute for clean shutdown. */
export function dgtQuantumMilliseconds(value: string | undefined): number {
  if (value === undefined) return 0;
  const seconds = z.coerce.number().int().min(1).max(86400).parse(value);
  return Math.max(0, Math.min(780, seconds) * 1000 - 60000);
}

/** Serial, independently receipted steps; never another worker or scheduler slot. */
export async function runDgtQuantum(agent: { tick: (shouldYield: () => boolean) => Promise<boolean>; waitingForResources?: () => boolean }, options: {
  milliseconds: number;
  stopped: () => boolean;
  afterStep: () => Promise<void>;
  now?: () => number;
  waitForWork?: boolean;
}): Promise<number> {
  const now = options.now ?? (() => performance.now());
  const started = now();
  // A tick may contain an entire multi-file acquisition. Share the admission
  // deadline with its file checkpoints, not just with the outer tick loop.
  const shouldYield = () => options.stopped() ||
    (options.milliseconds > 0 && now() - started >= options.milliseconds);
  let steps = 0;
  while (!options.stopped() && steps < (options.waitForWork?1000:64) && (steps === 0 || now() - started < options.milliseconds)) {
    const worked = await agent.tick(shouldYield);
    steps++;
    await options.afterStep();
    if (!worked || agent.waitingForResources?.()) {
      if (!options.waitForWork) break;
      await new Promise(resolve => setTimeout(resolve, 5000));
    }
  }
  return steps;
}

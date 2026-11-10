import { rm, writeFile } from "node:fs/promises";
import type { Pool } from "pg";
import { createDatabasePool } from "../database.js";
import {
  HttpDrawpileCommandAgent,
  HttpProtectedMediaReadAuthorizer,
  HttpRecordingReadAuthorizer,
} from "./drawpile-command-agent.js";
import { loadDrawpileOutboxWorkerConfig } from "./drawpile-outbox-worker-config.js";
import { DrawpileOutboxWorker } from "./drawpile-outbox-worker.js";
import { assertDrawpileWorkerDatabaseContract } from "./drawpile-worker-database-contract.js";
import {DrawpileWorkerWake} from './drawpile-worker-wake.js';
import { DrawpileSessionRetirementWorker } from "./drawpile-session-retirement-worker.js";

// One live-session retirement per interval at most; provisioning and drawing
// commands always run first (the backlog of ~300 sessions drains in about an hour).
const SESSION_RETIREMENT_INTERVAL_SECONDS = 10;

const READINESS_PATH = "/tmp/rockdev-drawpile-worker-ready";
let startupPhase: "CONFIGURATION" | "DEPENDENCIES" | "DATABASE_CONTRACT" | "AGENT_CONTRACT" | "READINESS" = "CONFIGURATION";

async function main(): Promise<void> {
  const config = await loadDrawpileOutboxWorkerConfig();
  startupPhase = "DEPENDENCIES";
  const pool = createDatabasePool(config.databaseUrl);
  const wake=new DrawpileWorkerWake(pool,config.pollIntervalMs,error=>process.stderr.write(
    `${JSON.stringify({event:'topomare.drawpile.worker.listener_unavailable',errorKind:errorKind(error)})}\n`));
  try {
    const agent = new HttpDrawpileCommandAgent(
      config.commandAgentOrigin,
      config.commandAgentToken,
      config.requestTimeoutMs,
    );
    const media = new HttpProtectedMediaReadAuthorizer(
      config.mediaGatewayOrigin,
      config.mediaReadOrigin,
      config.mediaGatewayToken,
      config.requestTimeoutMs,
    );
    const recordings = new HttpRecordingReadAuthorizer(
      config.recordingProviderOrigin,
      config.recordingReadOrigin,
      config.recordingProviderToken,
      config.requestTimeoutMs,
    );
    const worker = new DrawpileOutboxWorker(pool, agent, media, recordings, {
      workerInstanceId: config.workerInstanceId,
      recoveryAfterSeconds: config.recoveryAfterSeconds,
      maxAttempts: config.maxAttempts,
      retryBaseSeconds: config.retryBaseSeconds,
      retryMaxSeconds: config.retryMaxSeconds,
      minimumReadAuthorizationLifetimeMs: config.minimumReadAuthorizationLifetimeMs,
    });

    const retirements = new DrawpileSessionRetirementWorker(pool, agent, {
      workerInstanceId: config.workerInstanceId,
      recoveryAfterSeconds: config.recoveryAfterSeconds,
      minimumIntervalSeconds: SESSION_RETIREMENT_INTERVAL_SECONDS,
      maxAttempts: config.maxAttempts,
      retryBaseSeconds: config.retryBaseSeconds,
      retryMaxSeconds: config.retryMaxSeconds,
    });

    startupPhase = "DATABASE_CONTRACT";
    await assertDrawpileWorkerDatabaseContract(pool);
    startupPhase = "AGENT_CONTRACT";
    await agent.assertContract();
    startupPhase = "READINESS";
    await markReady();
    process.stdout.write(
      `${JSON.stringify({
        event: "topomare.drawpile.worker.ready",
        workerInstanceId: config.workerInstanceId,
        databaseRole: "rockdev_drawpile_worker",
        drawpileRelease: "2.3.0",
        protocolVersion: "25.1",
      })}\n`,
    );

    let stopping = false;
    const requestStop = (): void => {
      stopping = true;
      wake.close();
    };
    process.once("SIGINT", requestStop);
    process.once("SIGTERM", requestStop);
    await wake.listen();

    while (!stopping) {
      wake.beginCycle();
      let drained=false;
      try {
        const result = await worker.runOnce();
        await markReady();
        if (result.status !== "IDLE") {
          drained=true;
          process.stdout.write(
            `${JSON.stringify({
              event: "topomare.drawpile.command.finalized",
              ...result,
            })}\n`,
          );
        } else {
          const retirement = await retirements.runOnce();
          if (retirement.status !== "IDLE") {
            drained = true;
            process.stdout.write(
              `${JSON.stringify({ event: "topomare.drawpile.session.retirement", ...retirement })}\n`,
            );
          }
        }
      } catch (error) {
        process.stderr.write(
          `${JSON.stringify({
            event: "topomare.drawpile.worker.cycle_failed",
            errorKind: errorKind(error),
          })}\n`,
        );
      }
      if (stopping) break;
      if(!drained)await wake.wait();
    }
  } finally {
    wake.close();
    await clearReady();
    await closePool(pool);
  }
}

async function markReady(): Promise<void> {
  await writeFile(READINESS_PATH, `${Date.now()}\n`, { mode: 0o600 });
}

async function clearReady(): Promise<void> {
  await rm(READINESS_PATH, { force: true }).catch(() => undefined);
}

async function closePool(pool: Pool): Promise<void> {
  await pool.end().catch(() => undefined);
}

function errorKind(error: unknown): string {
  return error instanceof Error ? error.constructor.name : "UnexpectedError";
}

await main().catch((error: unknown) => {
  process.stderr.write(
    `${JSON.stringify({
      event: "topomare.drawpile.worker.startup_failed",
      errorKind: errorKind(error),
      startupPhase,
      ...(error instanceof Error && "code" in error && typeof error.code === "string" &&
        /^(?:[A-Z][A-Z0-9_]{1,63}|[0-9]{5})$/u.test(error.code) ? { errorCode: error.code } : {}),
    })}\n`,
  );
  process.exitCode = 1;
});

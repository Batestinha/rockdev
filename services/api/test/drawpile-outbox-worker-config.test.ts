import { chmod, mkdtemp, rm, symlink, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { vi } from "vitest";
import { loadDrawpileOutboxWorkerConfig } from "../src/rockdev/drawpile-outbox-worker-config.js";

const temporaryDirectories: string[] = [];

async function fixtureEnvironment(): Promise<NodeJS.ProcessEnv> {
  const directory = await mkdtemp(join(tmpdir(), "topomare-drawpile-worker-config-"));
  temporaryDirectories.push(directory);
  const database = join(directory, "database-url");
  const agentToken = join(directory, "agent-token");
  const mediaToken = join(directory, "media-token");
  const recordingToken = join(directory, "recording-token");
  await Promise.all([
    writeFile(
      database,
      "postgresql://rockdev_drawpile_worker:worker-password-xxxxxxxxxxxxxxxxxxxx@database:5432/rockdev\n",
    ),
    writeFile(agentToken, "agent-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n"),
    writeFile(mediaToken, "media-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n"),
    writeFile(recordingToken, "recording-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxx\n"),
  ]);
  await Promise.all([
    chmod(database, 0o600), chmod(agentToken, 0o600), chmod(mediaToken, 0o600),
    chmod(recordingToken, 0o600),
  ]);
  return {
    ROCKDEV_DRAWPILE_WORKER_DATABASE_URL_FILE: database,
    ROCKDEV_DRAWPILE_COMMAND_AGENT_ORIGIN: "https://drawpile-agent.topomare.de",
    ROCKDEV_DRAWPILE_COMMAND_AGENT_TOKEN_FILE: agentToken,
    ROCKDEV_DRAWPILE_MEDIA_GATEWAY_ORIGIN: "https://media.topomare.de",
    ROCKDEV_DRAWPILE_MEDIA_READ_ORIGIN: "https://media.topomare.de",
    ROCKDEV_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE: mediaToken,
    ROCKDEV_DRAWPILE_RECORDING_PROVIDER_ORIGIN: "https://recordings.topomare.de",
    ROCKDEV_DRAWPILE_RECORDING_READ_ORIGIN: "https://recordings.topomare.de",
    ROCKDEV_DRAWPILE_RECORDING_PROVIDER_TOKEN_FILE: recordingToken,
    ROCKDEV_DRAWPILE_WORKER_INSTANCE_ID: "drawpile.production-1",
  };
}

afterEach(async () => {
  vi.restoreAllMocks();
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

describe("Drawpile outbox worker configuration", () => {
  it("loads only file-backed credentials and bounded production values", async () => {
    await expect(loadDrawpileOutboxWorkerConfig(await fixtureEnvironment())).resolves.toMatchObject({
      databaseUrl: expect.stringContaining("rockdev_drawpile_worker"),
      commandAgentOrigin: "https://drawpile-agent.topomare.de",
      mediaGatewayOrigin: "https://media.topomare.de",
      mediaReadOrigin: "https://media.topomare.de",
      recordingProviderOrigin: "https://recordings.topomare.de",
      recordingReadOrigin: "https://recordings.topomare.de",
      workerInstanceId: "drawpile.production-1",
      maxAttempts: 8,
      recoveryAfterSeconds: 300,
    });
  });

  it("rejects reserved origins, direct credentials, and incoherent retry bounds", async () => {
    const reserved = await fixtureEnvironment();
    reserved.ROCKDEV_DRAWPILE_COMMAND_AGENT_ORIGIN = "https://agent.example.invalid";
    await expect(loadDrawpileOutboxWorkerConfig(reserved)).rejects.toThrow(/non-reserved/u);

    const wrongRole = await fixtureEnvironment();
    await writeFile(
      wrongRole.ROCKDEV_DRAWPILE_WORKER_DATABASE_URL_FILE!,
      "postgresql://rockdev_owner:owner-password@database:5432/rockdev\n",
    );
    await expect(loadDrawpileOutboxWorkerConfig(wrongRole)).rejects.toThrow(/runtime credential/u);

    const wrongDatabase = await fixtureEnvironment();
    await writeFile(
      wrongDatabase.ROCKDEV_DRAWPILE_WORKER_DATABASE_URL_FILE!,
      "postgresql://rockdev_drawpile_worker:worker-password-xxxxxxxxxxxxxxxxxxxx@database:5432/another\n",
    );
    await expect(loadDrawpileOutboxWorkerConfig(wrongDatabase)).rejects.toThrow(
      /runtime credential/u,
    );

    const encodedPassword = await fixtureEnvironment();
    await writeFile(
      encodedPassword.ROCKDEV_DRAWPILE_WORKER_DATABASE_URL_FILE!,
      "postgresql://rockdev_drawpile_worker:%77orker-password-xxxxxxxxxxxxxxxxxxxx@database:5432/rockdev\n",
    );
    await expect(loadDrawpileOutboxWorkerConfig(encodedPassword)).rejects.toThrow(
      /runtime credential/u,
    );

    const retry = await fixtureEnvironment();
    retry.ROCKDEV_DRAWPILE_RETRY_BASE_SECONDS = "100";
    retry.ROCKDEV_DRAWPILE_RETRY_MAX_SECONDS = "10";
    await expect(loadDrawpileOutboxWorkerConfig(retry)).rejects.toThrow(/retry base/u);

    const sharedPaths = await fixtureEnvironment();
    sharedPaths.ROCKDEV_DRAWPILE_MEDIA_GATEWAY_TOKEN_FILE =
      sharedPaths.ROCKDEV_DRAWPILE_COMMAND_AGENT_TOKEN_FILE;
    await expect(loadDrawpileOutboxWorkerConfig(sharedPaths)).rejects.toThrow(/distinct/u);

    const sharedOrigins = await fixtureEnvironment();
    sharedOrigins.ROCKDEV_DRAWPILE_MEDIA_GATEWAY_ORIGIN =
      sharedOrigins.ROCKDEV_DRAWPILE_COMMAND_AGENT_ORIGIN;
    sharedOrigins.ROCKDEV_DRAWPILE_MEDIA_READ_ORIGIN =
      sharedOrigins.ROCKDEV_DRAWPILE_COMMAND_AGENT_ORIGIN;
    await expect(loadDrawpileOutboxWorkerConfig(sharedOrigins)).rejects.toThrow(/distinct/u);

    const mismatchedMediaOrigins = await fixtureEnvironment();
    mismatchedMediaOrigins.ROCKDEV_DRAWPILE_MEDIA_READ_ORIGIN = "https://objects.topomare.de";
    await expect(loadDrawpileOutboxWorkerConfig(mismatchedMediaOrigins)).rejects.toThrow(
      /media control\/read origins must match/u,
    );

    const weakLease = await fixtureEnvironment();
    weakLease.ROCKDEV_DRAWPILE_RECOVERY_AFTER_SECONDS = "30";
    weakLease.ROCKDEV_DRAWPILE_REQUEST_TIMEOUT_MS = "60000";
    await expect(loadDrawpileOutboxWorkerConfig(weakLease)).rejects.toThrow(/lease margin/u);

    const expiringAuthorization = await fixtureEnvironment();
    expiringAuthorization.ROCKDEV_DRAWPILE_REQUEST_TIMEOUT_MS = "30000";
    expiringAuthorization.ROCKDEV_DRAWPILE_MINIMUM_READ_AUTHORIZATION_LIFETIME_MS =
      "30000";
    await expect(loadDrawpileOutboxWorkerConfig(expiringAuthorization)).rejects.toThrow(
      /outlive/u,
    );
  });

  it("never reflects a malformed database URL secret in the validation error", async () => {
    const malformed = await fixtureEnvironment();
    const secret = "postgresql://rockdev_drawpile_worker:do-not-log-this-password[%";
    await writeFile(malformed.ROCKDEV_DRAWPILE_WORKER_DATABASE_URL_FILE!, `${secret}\n`);
    try {
      await loadDrawpileOutboxWorkerConfig(malformed);
      throw new Error("expected malformed database URL to fail");
    } catch (error) {
      expect(String(error)).toMatch(/database URL is invalid/u);
      expect(String(error)).not.toContain("do-not-log-this-password");
    }
  });

  it("opens only private regular credential files owned by the runtime UID", async () => {
    const wrongMode = await fixtureEnvironment();
    await chmod(wrongMode.ROCKDEV_DRAWPILE_WORKER_DATABASE_URL_FILE!, 0o644);
    await expect(loadDrawpileOutboxWorkerConfig(wrongMode)).rejects.toThrow(/mode/u);

    const linked = await fixtureEnvironment();
    const linkedPath = `${linked.ROCKDEV_DRAWPILE_WORKER_DATABASE_URL_FILE!}-link`;
    await symlink(linked.ROCKDEV_DRAWPILE_WORKER_DATABASE_URL_FILE!, linkedPath);
    linked.ROCKDEV_DRAWPILE_WORKER_DATABASE_URL_FILE = linkedPath;
    await expect(loadDrawpileOutboxWorkerConfig(linked)).rejects.toThrow(/unavailable/u);

    const wrongOwner = await fixtureEnvironment();
    const actualUid = process.getuid?.();
    expect(actualUid).toBeTypeOf("number");
    vi.spyOn(process, "getuid").mockReturnValue(actualUid! + 1);
    await expect(loadDrawpileOutboxWorkerConfig(wrongOwner)).rejects.toThrow(/ownership/u);
  });
});

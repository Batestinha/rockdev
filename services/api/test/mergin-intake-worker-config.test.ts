import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadMerginIntakeWorkerConfig } from "../src/rockdev/mergin-intake-worker-config.js";

const directories: string[] = [];

afterEach(async () => {
  await Promise.all(directories.splice(0).map((path) => rm(path, { recursive: true, force: true })));
});

async function fixtureEnvironment(): Promise<NodeJS.ProcessEnv> {
  const directory = await mkdtemp(join(tmpdir(), "topomare-mergin-worker-config-"));
  directories.push(directory);
  const databaseFile = join(directory, "database-url");
  const credentialFile = join(directory, "reader.json");
  await writeFile(
    databaseFile,
    "postgresql://rockdev_mergin_worker:test-password@database:5432/rockdev\n",
    { mode: 0o600 },
  );
  await writeFile(
    credentialFile,
    `${JSON.stringify({ login: "dedicated-reader", password: "test-reader-password" })}\n`,
    { mode: 0o600 },
  );
  return {
    ROCKDEV_MERGIN_WORKER_DATABASE_URL_FILE: databaseFile,
    ROCKDEV_MERGIN_ORIGIN: "http://mergin-server:5000",
    ROCKDEV_MERGIN_PROVIDER_NAMESPACE: "topomare-ce",
    ROCKDEV_MERGIN_READER_CREDENTIAL_FILE: credentialFile,
    ROCKDEV_MERGIN_WORKER_INSTANCE_ID: "mergin.worker-1",
  };
}

describe("Mergin intake worker config", () => {
  it("loads bounded file-backed secrets and secure defaults", async () => {
    const config = await loadMerginIntakeWorkerConfig(await fixtureEnvironment());
    expect(config).toMatchObject({
      databaseUrl:
        "postgresql://rockdev_mergin_worker:test-password@database:5432/rockdev",
      merginOrigin: "http://mergin-server:5000",
      providerNamespace: "topomare-ce",
      workerInstanceId: "mergin.worker-1",
      pollIntervalMs: 30_000,
      maxVersionsPerProject: 25,
      failureBackoffBaseMs: 30_000,
      failureBackoffMaxMs: 3_600_000,
      temporaryDirectory: "/tmp",
    });
    await expect(config.readCredential()).resolves.toEqual({
      login: "dedicated-reader",
      password: "test-reader-password",
    });
  });

  it("rejects wrong-role, malformed database, and partial reader credential contracts", async () => {
    const wrongRole = await fixtureEnvironment();
    await writeFile(
      wrongRole.ROCKDEV_MERGIN_WORKER_DATABASE_URL_FILE!,
      "postgresql://topomare_runtime:test-password@database:5432/rockdev\n",
    );
    await expect(loadMerginIntakeWorkerConfig(wrongRole)).rejects.toThrow(
      /dedicated rockdev_mergin_worker login/u,
    );

    const insecure = await fixtureEnvironment();
    await writeFile(insecure.ROCKDEV_MERGIN_WORKER_DATABASE_URL_FILE!, "https://db.invalid\n");
    await expect(loadMerginIntakeWorkerConfig(insecure)).rejects.toThrow(
      /dedicated rockdev_mergin_worker login/u,
    );

    const unexpectedEndpoint = await fixtureEnvironment();
    await writeFile(
      unexpectedEndpoint.ROCKDEV_MERGIN_WORKER_DATABASE_URL_FILE!,
      "postgresql://rockdev_mergin_worker:test-password@database:5432/rockdev?sslmode=disable\n",
    );
    await expect(loadMerginIntakeWorkerConfig(unexpectedEndpoint)).rejects.toThrow(
      /dedicated rockdev_mergin_worker login/u,
    );

    const partial = await fixtureEnvironment();
    const config = await loadMerginIntakeWorkerConfig(partial);
    await writeFile(
      partial.ROCKDEV_MERGIN_READER_CREDENTIAL_FILE!,
      JSON.stringify({ login: "reader" }),
    );
    await expect(config.readCredential()).rejects.toThrow(/credential file is invalid/u);
  });

  it("requires explicit worker identity and coherent backoff bounds", async () => {
    const missingIdentity = await fixtureEnvironment();
    delete missingIdentity.ROCKDEV_MERGIN_WORKER_INSTANCE_ID;
    await expect(loadMerginIntakeWorkerConfig(missingIdentity)).rejects.toThrow();

    const invalidBackoff = await fixtureEnvironment();
    invalidBackoff.ROCKDEV_MERGIN_FAILURE_BACKOFF_BASE_MS = "2000";
    invalidBackoff.ROCKDEV_MERGIN_FAILURE_BACKOFF_MAX_MS = "1000";
    await expect(loadMerginIntakeWorkerConfig(invalidBackoff)).rejects.toThrow(
      /backoff base cannot exceed/u,
    );
  });

  it("accepts only the exact internal Mergin control origin", async () => {
    for (const origin of [
      "https://rockdevmap.topomare.de",
      "http://server:5000",
      "http://mergin-server:5001",
      "http://mergin-server:5000/",
    ]) {
      const input = await fixtureEnvironment();
      input.ROCKDEV_MERGIN_ORIGIN = origin;
      await expect(loadMerginIntakeWorkerConfig(input)).rejects.toThrow();
    }
  });
});

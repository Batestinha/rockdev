import { chmod, link, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { loadRecordingProviderConfig } from "../src/rockdev/recording-provider-config.js";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map((path) => rm(path, { recursive: true })));
});

async function fixture(): Promise<NodeJS.ProcessEnv> {
  const root = await mkdtemp(join(tmpdir(), "rockdev-recording-provider-"));
  temporaryDirectories.push(root);
  const sourceRoot = join(process.cwd(), "../drawpile-command-agent/test/fixtures");
  const files = {
    database: join(root, "database"),
    token: join(root, "token"),
    hmac: join(root, "hmac"),
    key: join(root, "key"),
    certificate: join(root, "certificate"),
  };
  await Promise.all([
    writeFile(files.database,
      "postgresql://rockdev_recording_provider:recording-password-xxxxxxxxxxxxxxxx@database:5432/rockdev\n"),
    writeFile(files.token, "recording-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx\n"),
    writeFile(files.hmac, Buffer.alloc(32, 0x5a).toString("base64url") + "\n"),
    writeFile(files.key, await readFile(join(sourceRoot, "test-tls-key.pem"))),
    writeFile(files.certificate, await readFile(join(sourceRoot, "test-tls-certificate.pem"))),
  ]);
  await Promise.all(Object.values(files).map((path) => chmod(path, 0o600)));
  return {
    ROCKDEV_RECORDING_PROVIDER_DATABASE_URL_FILE: files.database,
    ROCKDEV_RECORDING_PROVIDER_SERVICE_TOKEN_FILE: files.token,
    ROCKDEV_RECORDING_PROVIDER_CAPABILITY_HMAC_FILE: files.hmac,
    ROCKDEV_RECORDING_PROVIDER_TLS_KEY_FILE: files.key,
    ROCKDEV_RECORDING_PROVIDER_TLS_CERTIFICATE_FILE: files.certificate,
    ROCKDEV_RECORDING_PROVIDER_PUBLIC_ORIGIN: "https://recording-provider:59643",
  };
}

describe("recording-provider configuration", () => {
  it("loads only distinct owner-private files for the dedicated database role", async () => {
    await expect(loadRecordingProviderConfig(await fixture())).resolves.toMatchObject({
      publicOrigin: "https://recording-provider:59643",
      port: 59643,
      serviceToken: "recording-token-xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
    });
  });

  it("rejects shared inodes and a database authority outside the exact boundary", async () => {
    const shared = await fixture();
    const replacement = `${shared.ROCKDEV_RECORDING_PROVIDER_SERVICE_TOKEN_FILE}-hardlink`;
    await link(shared.ROCKDEV_RECORDING_PROVIDER_SERVICE_TOKEN_FILE!, replacement);
    shared.ROCKDEV_RECORDING_PROVIDER_CAPABILITY_HMAC_FILE = replacement;
    await expect(loadRecordingProviderConfig(shared)).rejects.toThrow(/distinct inodes/u);

    const wrongRole = await fixture();
    await writeFile(wrongRole.ROCKDEV_RECORDING_PROVIDER_DATABASE_URL_FILE!,
      "postgresql://rockdev_owner:recording-password-xxxxxxxxxxxxxxxx@database:5432/rockdev\n");
    await expect(loadRecordingProviderConfig(wrongRole)).rejects.toThrow(/credential shape/u);
  });
});

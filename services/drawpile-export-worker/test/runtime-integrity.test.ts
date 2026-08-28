import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { assertDrawpileExportRuntimeIntegrity } from "../src/verifier.js";

const roots: string[] = [];
const digest = (bytes: Buffer | string): string =>
  createHash("sha256").update(bytes).digest("hex");

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })));
});

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), "rockdev-export-integrity."));
  roots.push(root);
  const protocolBytes = await readFile(resolve("export-protocol-v1.json"));
  const paths = {
    manifestPath: join(root, "runtime-integrity-v1.json"),
    protocolPath: join(root, "export-protocol-v1.json"),
    nativeVerifierPath: join(root, "native-verifier-cli.js"),
    dprectoolPath: join(root, "dprectool"),
    drawpileCmdPath: join(root, "drawpile-cmd"),
  };
  const binaries = [Buffer.from("native"), Buffer.from("dprectool"), Buffer.from("drawpile-cmd")];
  await Promise.all([
    writeFile(paths.protocolPath, protocolBytes, { mode: 0o600 }),
    writeFile(paths.nativeVerifierPath, binaries[0], { mode: 0o700 }),
    writeFile(paths.dprectoolPath, binaries[1], { mode: 0o700 }),
    writeFile(paths.drawpileCmdPath, binaries[2], { mode: 0o700 }),
  ]);
  const manifestBytes = Buffer.from(`${JSON.stringify({
    schemaVersion: "rockdev.drawpile-export-runtime-integrity.v1",
    files: [
      { name: "native-verifier-cli", sha256: digest(binaries[0]) },
      { name: "dprectool", sha256: digest(binaries[1]) },
      { name: "drawpile-cmd", sha256: digest(binaries[2]) },
    ],
    protocolSha256: digest(protocolBytes),
  })}\n`);
  await writeFile(paths.manifestPath, manifestBytes, { mode: 0o600 });
  return {
    ...paths,
    expectedManifestSha256: digest(manifestBytes),
    expectedProtocolSha256: digest(protocolBytes),
    maximumFileBytes: 1_048_576,
  };
}

describe("Drawpile export runtime integrity", () => {
  it("binds the JS verifier, both native replay tools, and the protocol identity", async () => {
    await expect(assertDrawpileExportRuntimeIntegrity(await fixture())).resolves.toBeUndefined();
  });

  it("rejects a changed replay binary", async () => {
    const input = await fixture();
    await writeFile(input.drawpileCmdPath, "changed", { mode: 0o700 });
    await expect(assertDrawpileExportRuntimeIntegrity(input)).rejects.toThrow(/integrity/u);
  });

  it("rejects a relabeled or changed protocol identity", async () => {
    const input = await fixture();
    await writeFile(input.protocolPath, "{}\n", { mode: 0o600 });
    await expect(assertDrawpileExportRuntimeIntegrity(input)).rejects.toThrow();
  });
});

import assert from "node:assert/strict";
import { dirname, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import {
  parseReleaseEnvironment,
  validateDigestPinnedImage,
  validateDrawpileUpstreamSource,
  validateProductionRepository,
} from "./release-build-contract.mjs";

const repositoryRoot = resolve(dirname(fileURLToPath(import.meta.url)), "..");

test("build environments use strict single-line keys", () => {
  assert.deepEqual([...parseReleaseEnvironment("A=one\nB=two\n")], [["A", "one"], ["B", "two"]]);
  assert.throws(() => parseReleaseEnvironment("A=one\nA=two\n"), /duplicate key/u);
});

test("build image arguments are digest pinned", () => {
  const digest = "12".repeat(32);
  assert.equal(validateDigestPinnedImage("NODE", `node@sha256:${digest}`), "node");
  assert.throws(() => validateDigestPinnedImage("NODE", "node:22"), /not digest-pinned/u);
});

test("production build input rejects Compose builds and source mounts", () => {
  const input = {
    composeText: "services:\n  api:\n    image: example@sha256:digest\n",
    dockerfileText: "FROM ${NODE_IMAGE}\n",
    drawpileContainerfileText: "FROM ${DRAWPILE_IMAGE}\n",
    drawpileToolchainContainerfileText: "FROM ${TOOLCHAIN_IMAGE}\n",
  };
  assert.doesNotThrow(() => validateProductionRepository(input));
  assert.throws(() => validateProductionRepository({ ...input,
    composeText: `${input.composeText}    build: .\n` }), /contains a build/u);
});

test("the vendored official Drawpile source and Rockdev overlay match their exact inventories",
  async () => {
    const identity = await validateDrawpileUpstreamSource(repositoryRoot);
    assert.equal(identity.upstreamTag, "2.3.0");
    assert.equal(identity.overlay.patchPath, "integration.patch");
  });

#!/usr/bin/env node

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

const MAXIMUM_FILE_BYTES = 536_870_912;
const EXPECTED_ARGUMENTS = ["--output", "--native", "--dprectool", "--drawpile-cmd", "--protocol"];

function fail(message) {
  throw new Error(`Drawpile runtime integrity generation failed: ${message}`);
}

function parseArguments() {
  const args = process.argv.slice(2);
  if (args.length !== EXPECTED_ARGUMENTS.length * 2) fail("invalid arguments");
  const values = new Map();
  for (let index = 0; index < args.length; index += 2) {
    const key = args[index];
    const value = args[index + 1];
    if (key !== EXPECTED_ARGUMENTS[index / 2] || !value || !isAbsolute(value) ||
        resolve(value) !== value) {
      fail("paths must be absolute, normalized, and in canonical argument order");
    }
    values.set(key, value);
  }
  return values;
}

async function hashStableFile(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size < 1 || before.size > MAXIMUM_FILE_BYTES) {
      fail(`${path} is not one bounded regular file`);
    }
    const digest = createHash("sha256");
    for await (const chunk of handle.createReadStream({ autoClose: false })) digest.update(chunk);
    const after = await handle.stat();
    if (before.dev !== after.dev || before.ino !== after.ino || before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs || before.ctimeMs !== after.ctimeMs) {
      fail(`${path} changed while it was read`);
    }
    return digest.digest("hex");
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function main() {
  const args = parseArguments();
  const files = [
    ["native-verifier-cli", args.get("--native")],
    ["dprectool", args.get("--dprectool")],
    ["drawpile-cmd", args.get("--drawpile-cmd")],
  ];
  const protocolSha256 = await hashStableFile(args.get("--protocol"));
  const manifest = {
    schemaVersion: "rockdev.drawpile-export-runtime-integrity.v1",
    files: await Promise.all(files.map(async ([name, path]) => ({
      name,
      sha256: await hashStableFile(path),
    }))),
    protocolSha256,
  };
  await writeFile(args.get("--output"), `${JSON.stringify(manifest)}\n`, {
    mode: 0o444,
    flag: "wx",
  });
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : "integrity generation failed"}\n`);
  process.exitCode = 1;
});

#!/usr/bin/env node

import { createHash } from "node:crypto";
import { constants } from "node:fs";
import { open, readdir, realpath, stat, writeFile } from "node:fs/promises";
import { spawnSync } from "node:child_process";
import { isAbsolute, join, relative, resolve, sep } from "node:path";

const EXPECTED = Object.freeze({
  schemaVersion: "rockdev.drawpile-upstream-source.v1",
  upstreamTag: "2.3.0",
  upstreamTagObject: "b0bc6761514f2d18f532f607898706ed51639a7e",
  upstreamCommit: "ff243e30e25f5ee08b6d5e750a00b33e114ef8b9",
  upstreamTree: "25669092bb5794e5226ab13fabdb6a0c48396a28",
  protocolVersion: "25.1",
});

function fail(message) {
  throw new Error(`Drawpile upstream identity generation failed: ${message}`);
}

function argumentsFromProcess() {
  const args = process.argv.slice(2);
  if (
    args.length !== 6 || args[0] !== "--repository" ||
    args[2] !== "--source" || args[4] !== "--output" ||
    !isAbsolute(args[1]) || !isAbsolute(args[3]) || !isAbsolute(args[5])
  ) {
    fail("usage: --repository /absolute/clean-checkout --source /absolute/import --output /absolute/new-file");
  }
  return {
    repository: resolve(args[1]),
    source: resolve(args[3]),
    output: resolve(args[5]),
  };
}

function git(repository, args) {
  const result = spawnSync("git", ["-C", repository, ...args], {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (result.error || result.status !== 0) fail(`git ${args[0]} failed`);
  return result.stdout.trim();
}

async function filesUnder(root, directory = root) {
  const result = [];
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isSymbolicLink()) fail(`symbolic link is not allowed: ${relative(root, path)}`);
    if (entry.isDirectory()) result.push(...await filesUnder(root, path));
    else if (entry.isFile()) result.push(path);
    else fail(`unsupported source entry: ${relative(root, path)}`);
  }
  return result;
}

async function hashFile(path) {
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  const hash = createHash("sha256");
  try {
    const before = await handle.stat();
    if (!before.isFile() || before.size > 512 * 1024 * 1024) fail("source file is oversized");
    for await (const chunk of handle.createReadStream({ autoClose: false })) hash.update(chunk);
    const after = await handle.stat();
    if (
      before.dev !== after.dev || before.ino !== after.ino ||
      before.size !== after.size || before.mtimeMs !== after.mtimeMs
    ) fail("source file changed while hashing");
    return { sizeBytes: before.size, sha256: hash.digest("hex") };
  } finally {
    await handle.close().catch(() => undefined);
  }
}

async function main() {
  const input = argumentsFromProcess();
  if (
    await realpath(input.repository) !== input.repository ||
    await realpath(input.source) !== input.source
  ) fail("repository and source paths must be canonical");
  if (git(input.repository, ["status", "--porcelain=v1", "--untracked-files=all"])) {
    fail("upstream checkout is not clean");
  }
  if (
    git(input.repository, ["rev-parse", "HEAD"]) !== EXPECTED.upstreamCommit ||
    git(input.repository, ["rev-parse", "HEAD^{tree}"]) !== EXPECTED.upstreamTree
  ) fail("upstream checkout is not the reviewed 2.3.0 commit and tree");

  const tracked = git(input.repository, ["ls-files", "-z"])
    .split("\0").filter(Boolean).sort();
  const sourceFiles = (await filesUnder(input.source))
    .map((path) => relative(input.source, path).split(sep).join("/"))
    .sort();
  if (
    tracked.length !== sourceFiles.length ||
    tracked.some((path, index) => path !== sourceFiles[index])
  ) fail("imported source file set differs from the upstream Git tree");

  const files = [];
  for (const path of sourceFiles) {
    const imported = await hashFile(join(input.source, path));
    const upstream = await hashFile(join(input.repository, path));
    if (
      imported.sizeBytes !== upstream.sizeBytes ||
      imported.sha256 !== upstream.sha256
    ) fail(`imported source differs at ${path}`);
    files.push({ path, ...imported });
  }
  await stat(input.output).then(
    () => fail("output already exists"),
    (error) => {
      if (error?.code !== "ENOENT") throw error;
    },
  );
  const identity = { ...EXPECTED, files };
  await writeFile(input.output, `${JSON.stringify(identity, null, 2)}\n`, {
    mode: 0o644,
    flag: "wx",
  });
}

main().catch((error) => {
  process.stderr.write(`${error instanceof Error ? error.message : "identity generation failed"}\n`);
  process.exitCode = 1;
});

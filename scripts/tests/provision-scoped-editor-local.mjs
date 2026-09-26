#!/usr/bin/env node
// Create one fresh synthetic photo and two real layers in the disposable local Drawpile server.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";

const [root, name, bindingPath] = process.argv.slice(2);
assert(root && isAbsolute(root) && resolve(root).startsWith("/tmp/") &&
  /^[a-z0-9-]{1,40}$/u.test(name ?? "") &&
  (!bindingPath || isAbsolute(bindingPath) && resolve(bindingPath).startsWith("/tmp/")),
"usage: node scripts/tests/provision-scoped-editor-local.mjs /tmp/fixture-root photo-name [/tmp/binding.json]");
const envFile = `${root}/native-env`;
assert.equal((await stat(envFile)).mode & 0o777, 0o600,
  "local fixture credential file must be private");
const directory = `${root}/${name}`;
const repository = resolve(".");

function command(executable, args) {
  const result = spawnSync(executable, args, { cwd: repository, encoding: "utf8",
    maxBuffer: 4 * 1024 * 1024 });
  assert.equal(result.status, 0, `${executable} failed: ${result.stderr || result.stdout}`);
  return result.stdout;
}

const nativeScript = (operation) => `
set -eu
mkdir -p /tmp/native-home /tmp/native-runtime
chmod 700 /tmp/native-home /tmp/native-runtime
printf %s "$DRAWPILE_FIXTURE_ACCOUNT_PASSWORD" > /tmp/account-pass
printf %s "$DRAWPILE_FIXTURE_OPERATOR_ROOT" > /tmp/operator-root
printf %s "$DRAWPILE_FIXTURE_CERT_B64" | base64 -d > /tmp/server-cert.pem
exec 3</tmp/input.json 4</tmp/account-pass 5</tmp/operator-root 7</tmp/server-cert.pem
${operation === "provision" ? "exec 6</tmp/pixels.rgba" : ""}
HOME=/tmp/native-home XDG_CONFIG_HOME=/tmp/native-home XDG_CACHE_HOME=/tmp/native-home \
XDG_RUNTIME_DIR=/tmp/native-runtime exec /usr/local/bin/topomare-drawpile-native ${operation}
`;

function native(operation, input, pixels) {
  const container = `rockdev-scoped-${name}-${operation}-${randomUUID().slice(0, 8)}`;
  command("docker", ["create", "--name", container, "--network", "rockdev-scoped-fixture",
    "--env-file", envFile, "--entrypoint", "sh", "rockdev-drawpile-native:local",
    "-c", nativeScript(operation)]);
  try {
    command("docker", ["cp", input, `${container}:/tmp/input.json`]);
    if (pixels) command("docker", ["cp", pixels, `${container}:/tmp/pixels.rgba`]);
    const output = command("docker", ["start", "--attach", container]);
    const line = output.trim().split("\n").findLast((value) => value.startsWith("{"));
    assert(line, `${operation} did not return a result`);
    const result = JSON.parse(line);
    assert.equal(result.status, "succeeded", `${operation} rejected: ${line}`);
    return result;
  } finally {
    spawnSync("docker", ["rm", "-f", container], { encoding: "utf8" });
  }
}

if (bindingPath) {
  const binding = JSON.parse(await readFile(bindingPath, "utf8"));
  const metadata = JSON.parse(await readFile(`${directory}/metadata.json`, "utf8"));
  for (const key of ["drawingDocumentId", "photoId", "backgroundBlobId"]) {
    assert.equal(metadata[key], binding[key], `native photo ${key} differs from Rockdev record`);
  }
} else {
  command("node", ["--import", "tsx", "scripts/tests/create-scoped-editor-photo.mjs", directory]);
}
const provision = native("provision", `${directory}/provision.json`, `${directory}/pixels.rgba`);
assert.match(provision.drawpileSessionUlid, /^[0-9a-z]{26}$/u);
command("node", ["--import", "tsx", "scripts/tests/create-scoped-editor-routes.mjs",
  directory, provision.drawpileSessionUlid,...(bindingPath?[bindingPath]:[])]);
const routePath = `${directory}/routes.json`;
const routes = JSON.parse(await readFile(routePath, "utf8"));
for (const [index, problem] of routes.problems.entries()) {
  const result = native("route-layer", `${directory}/${problem.routeFile}`);
  assert(Number.isSafeInteger(result.drawpileLayerId) && result.drawpileLayerId > 1);
  problem.layerId = result.drawpileLayerId;
  assert.match(problem.stableCode,/^R[0-9]{3,}$/u);
}
await writeFile(routePath, JSON.stringify(routes, null, 2) + "\n", { mode: 0o644 });
process.stdout.write(JSON.stringify({ photoDirectory: name,
  drawpileSessionUlid: provision.drawpileSessionUlid,
  layerIds: routes.problems.map((problem) => problem.layerId) }) + "\n");

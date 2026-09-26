#!/usr/bin/env node
// Disposable local edge for pointer-driven Drawpile checks. Never expose this server publicly.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { spawnSync } from "node:child_process";
import { createServer } from "node:https";
import http from "node:http";
import { readFile, stat, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import pg from "pg";
import { DrawpileExternalAuthService, DrawpileTokenSigner } from "../../services/api/src/drawpile-auth-service.ts";
import { RockdevPhotoService } from "../../services/api/src/rockdev/photo-service.ts";
import { RockdevTopoWorkflowService } from "../../services/api/src/rockdev/topo-workflow-service.ts";
import { RockdevEditorLaunchResponseSchema, RockdevEditorPresentationSchema } from
  "@topomare/rockdev-contracts";

const [directory, portText, webPortText, photoDirectory = "large-photo",
  firefoxPhotoDirectory = photoDirectory] = process.argv.slice(2);
assert(directory && isAbsolute(directory) && resolve(directory).startsWith("/tmp/") &&
  Number.isInteger(Number(portText)) && Number(portText) > 0 && Number(portText) < 65536 &&
  Number.isInteger(Number(webPortText)) && Number(webPortText) > 0 && Number(webPortText) < 65536 &&
  /^[a-z0-9-]+$/u.test(photoDirectory) && /^[a-z0-9-]+$/u.test(firefoxPhotoDirectory),
"usage: node --import tsx scripts/tests/scoped-editor-local-edge.mjs /tmp/fixture-root TLS_PORT WEB_HTTP_PORT [chromium-photo-directory] [firefox-photo-directory]");
const port = Number(portText);
const webPort = Number(webPortText);
async function readPhoto(name) {
  const metadata = JSON.parse(await readFile(`${directory}/${name}/metadata.json`, "utf8"));
  const routes = JSON.parse(await readFile(`${directory}/${name}/routes.json`, "utf8"));
  assert(routes.problems.length === 2 &&
    routes.problems.every((problem) => Number.isSafeInteger(problem.layerId)));
  return { metadata, routes };
}
const chromiumPhoto = await readPhoto(photoDirectory);
const firefoxPhoto = firefoxPhotoDirectory === photoDirectory ? chromiumPhoto
  : await readPhoto(firefoxPhotoDirectory);
assert.deepEqual(chromiumPhoto.routes.problems.map((problem) => problem.presentationName),
  firefoxPhoto.routes.problems.map((problem) => problem.presentationName));
function photoFor(request) {
  return request.headers["user-agent"]?.includes("Firefox/") ? firefoxPhoto : chromiumPhoto;
}
const signer = new DrawpileTokenSigner(await readFile(`${directory}/signing-key`), "rockdev-development");
const databaseUrlFile = process.env.ROCKDEV_SCOPED_EDITOR_DB_URL_FILE;
assert(!databaseUrlFile || databaseUrlFile.startsWith("/tmp/"),
  "connected fixture database URL file must be private and under /tmp");
if (databaseUrlFile) {
  assert.equal((await stat(databaseUrlFile)).mode & 0o077, 0,
    "connected fixture database URL file must be owner-private");
}
const databaseUrl = databaseUrlFile ? (await readFile(databaseUrlFile, "utf8")).trim() : undefined;
if (databaseUrl) {
  const parsed = new URL(databaseUrl);
  assert.equal(parsed.hostname, "127.0.0.1");
  assert(["55487", "55488", "55489"].includes(parsed.port));
  assert.equal(parsed.pathname, "/rockdev");
}
const bindingPrefix = process.env.ROCKDEV_SCOPED_EDITOR_BINDING_PREFIX ?? "connected";
assert.match(bindingPrefix, /^[a-z][a-z0-9-]{0,20}$/u);
const connectedFixture = databaseUrlFile ? JSON.parse(await readFile(`${directory}/${bindingPrefix}-fixture.json`, "utf8")) : undefined;
const databasePool = databaseUrl ? new pg.Pool({ connectionString: databaseUrl, max: 4 }) : undefined;
const photoService = databasePool ? new RockdevPhotoService(databasePool,
  { check: async () => ({ allowed: true }) }, undefined) : undefined;
const workflows = databasePool ? new RockdevTopoWorkflowService(databasePool, photoService,
  undefined, "https://rockdevdraw.topomare.de") : undefined;
const externalAuth = databasePool ? new DrawpileExternalAuthService(databasePool, signer,
  { group: "rockdev-drawers", origin: "https://rockdevdraw.topomare.de" }) : undefined;
const certificate = await readFile(`${directory}/edge-cert.pem`);
const key = await readFile(`${directory}/edge-key.pem`);
const handoffRoot = resolve("vendor/drawpile/release/drawpile-auth");
const handoff = new Map(await Promise.all(["index.html", "handoff.js", "style.css"].map(async (name) =>
  [name, await readFile(`${handoffRoot}/${name}`)])));
const alias = connectedFixture?.alias ?? "tm_0000000000000000001";
const actor = connectedFixture?.actor ?? "10000000-0000-4000-8000-000000000001";
const group = "rockdev-drawers";
const nonce = randomUUID();
const launches = new Map();
const images = Object.fromEntries(["web", "server"].map((role) => {
  const tag = `rockdev-drawpile-${role}:local`;
  const container = `rockdev-scoped-fixture-${role}`;
  const containerImage = spawnSync("docker", ["inspect", container, "--format", "{{.Image}}"],
    { encoding: "utf8" });
  const tagImage = spawnSync("docker", ["image", "inspect", tag, "--format", "{{.Id}}"],
    { encoding: "utf8" });
  assert.equal(containerImage.status, 0, containerImage.stderr);
  assert.equal(tagImage.status, 0, tagImage.stderr);
  assert.equal(containerImage.stdout.trim(), tagImage.stdout.trim(),
    `${container} does not run the pinned candidate image`);
  const result = spawnSync("docker", ["image", "inspect", `rockdev-drawpile-${role}:local`,
    "--format", "{{index .RepoDigests 0}}"], { encoding: "utf8" });
  assert.equal(result.status, 0, result.stderr);
  const reference = result.stdout.trim();
  assert.match(reference, /@sha256:[a-f0-9]{64}$/u);
  return [role, reference];
}));
const identity = { fixtureKind: "DISPOSABLE_SYNTHETIC", nonce, images };
await writeFile(`${directory}/edge-identity.json`, JSON.stringify(identity, null, 2) + "\n", { mode: 0o600 });

function send(response, status, body, contentType = "application/json", headers = {}) {
  const bytes = Buffer.isBuffer(body) ? body : contentType === "application/json"
    ? Buffer.from(JSON.stringify(body)) : Buffer.from(body);
  response.writeHead(status, { "content-type": contentType, "content-length": bytes.length,
    "cache-control": "no-store", "x-content-type-options": "nosniff", ...headers });
  response.end(bytes);
}
async function launch(problemId, photo) {
  const { metadata, routes } = photo;
  const problem = routes.problems.find((item) => item.problemId === problemId);
  if (!problem) return undefined;
  if (workflows) {
    const result = await workflows.launchEditor({ userId: actor, displayName: "Connected fixture operator" },
      problemId, { mutationId: randomUUID() });
    launches.set(result.launchId, { problemId });
    return result;
  }
  const launchId = randomUUID();
  const leaseId = randomUUID();
  const tokenId = randomUUID();
  const expiresAt = new Date(Date.now() + 120_000);
  const currentWidth = Math.round(1.25 * Math.max(8,
    Math.min(20, Math.round(Math.min(metadata.width, metadata.height) * 0.005))));
  const widthPixels = Math.round(currentWidth * 1.25);
  const preset = { color: "#ff334e", opacity: 1, widthPixels,
    dashPaintWidths: 3, dashGapWidths: currentWidth * 3 / widthPixels, eraserWidthMultiplier: 2,
    canvasWidth: metadata.width, canvasHeight: metadata.height };
  const editorUrl = new URL("https://rockdevdraw.topomare.de/drawpile/");
  for (const [key, value] of Object.entries({ session: routes.drawpileSessionUlid,
    launch: launchId, problem: problemId, code: problem.stableCode, layer: String(problem.layerId) })) {
    editorUrl.searchParams.set(key, value);
  }
  launches.set(launchId, { photo, problem, leaseId, tokenId, expiresAt, preset,
    consumed: false });
  const { canvasWidth: _width, canvasHeight: _height, ...publicPreset } = preset;
  return RockdevEditorLaunchResponseSchema.parse({ launchId, problemId,
    drawingDocumentId: metadata.drawingDocumentId, expiresAt: expiresAt.toISOString(),
    editorUrl: editorUrl.href, preset: publicPreset });
}
function rockdevHtml(photo) {
  const { routes } = photo;
  const choices = routes.problems.map((problem) =>
    `<button type="button" data-problem="${problem.problemId}">${problem.presentationName}</button>`).join("");
  return `<!doctype html><html><head><meta charset="utf-8"><title>Synthetic Rockdev Boulder</title></head>
  <body><h1>Synthetic Boulder</h1><p>Disposable protected photo and two real Drawpile problem layers.</p>
  <button id="open" type="button">Open topo editor</button><div id="choices" hidden>${choices}</div>
  <script>
  document.getElementById('open').onclick=()=>{document.getElementById('choices').hidden=false};
  document.getElementById('choices').onclick=async(event)=>{
    const id=event.target?.getAttribute('data-problem');if(!id)return;
    const tab=window.open('about:blank','_blank');if(!tab)throw Error('Popup blocked');
    const response=await fetch('/__synthetic_fixture__/launch',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({problemId:id})});
    if(!response.ok){tab.close();throw Error('Launch rejected')}
    const result=await response.json();tab.location.replace(result.editorUrl);
    document.getElementById('choices').hidden=true;
  };
  </script></body></html>`;
}
async function bodyJson(request) {
  const parts = [];
  let size = 0;
  for await (const part of request) {
    size += part.length;
    if (size > 16_384) throw new Error("request too large");
    parts.push(part);
  }
  return JSON.parse(Buffer.concat(parts).toString("utf8"));
}
function proxyWeb(request, response) {
  const upstream = http.request({ host: "127.0.0.1", port: webPort, method: request.method,
    path: request.url, headers: { ...request.headers, host: "rockdevdraw.topomare.de" } }, (received) => {
    response.writeHead(received.statusCode ?? 502, received.headers);
    received.pipe(response);
  });
  upstream.on("error", () => send(response, 502, { error: "local Drawpile web unavailable" }));
  request.pipe(upstream);
}
const server = createServer({ key, cert: certificate }, async (request, response) => {
  try {
    const host = request.headers.host?.toLowerCase();
    const drawpileHost = host === "rockdevdraw.topomare.de";
    if (!drawpileHost && host !== "rockdev.topomare.de") {
      return send(response, 404, { error: "fixture host" });
    }
    const url = new URL(request.url, `https://${host}`);
    if (drawpileHost && !["/api/v1/drawpile/identity", "/api/v1/drawpile/auth"].includes(url.pathname)) {
      return proxyWeb(request, response);
    }
    if (url.pathname === "/__synthetic_fixture__/identity" && request.method === "GET") {
      return send(response, 200, identity);
    }
    if (url.pathname === "/browse" && request.method === "GET") {
      return send(response, 200, rockdevHtml(photoFor(request)), "text/html; charset=utf-8", {
        "set-cookie": "__Host-topomare-csrf=fixture-csrf; Path=/; Secure; SameSite=Strict",
      });
    }
    if (url.pathname === "/__synthetic_fixture__/launch" && request.method === "POST") {
      const result = await launch((await bodyJson(request)).problemId, photoFor(request));
      return send(response, result ? 200 : 404, result ?? { error: "problem not found" });
    }
    if (url.pathname === "/__synthetic_fixture__/done" && request.method === "POST" && workflows) {
      const input = await bodyJson(request);
      if (!launches.has(input.launchId) || launches.get(input.launchId).problemId !== input.problemId) {
        return send(response, 404, { error: "launch not found" });
      }
      return send(response, 200, await workflows.done(actor, input.problemId, { launchId: input.launchId }));
    }
    if (url.pathname.startsWith("/drawpile-auth/") && request.method === "GET") {
      const name = url.pathname.slice("/drawpile-auth/".length) || "index.html";
      const bytes = handoff.get(name);
      if (!bytes) return send(response, 404, { error: "handoff asset not found" });
      return send(response, 200, bytes, name.endsWith(".js") ? "text/javascript; charset=utf-8"
        : name.endsWith(".css") ? "text/css; charset=utf-8" : "text/html; charset=utf-8", {
        "content-security-policy": "default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; frame-ancestors https://rockdevdraw.topomare.de; base-uri 'none'; form-action 'none'",
        "cross-origin-embedder-policy": "require-corp",
        "cross-origin-resource-policy": "same-site",
      });
    }
    if (url.pathname === "/api/v1/drawpile/identity" && request.method === "GET") {
      return send(response, 200, externalAuth ? await externalAuth.identity(actor) : { username: alias });
    }
    if (url.pathname === "/api/v1/drawpile/auth" && request.method === "POST") {
      if (request.headers["x-topomare-csrf"] !== "fixture-csrf") {
        return send(response, 403, { error: "csrf" });
      }
      const input = await bodyJson(request);
      if (externalAuth) {
        return send(response, 200, await externalAuth.authenticate(actor, input));
      }
      const record = launches.get(input.launchId);
      if (!record || record.consumed || record.expiresAt.getTime() <= Date.now() ||
          input.username !== alias || input.group !== group ||
          typeof input.nonce !== "string" || !/^[1-9a-f][0-9a-f]{0,15}$/u.test(input.nonce)) {
        return send(response, 400, { error: "launch expired" });
      }
      const token = signer.sign({ userId: actor, username: alias, nonce: input.nonce,
        group, issuedAt: Math.floor(Date.now() / 1_000),
        expiresAt: Math.floor(record.expiresAt.getTime() / 1_000), tokenId: record.tokenId,
        launchId: input.launchId, drawingDocumentId: record.photo.metadata.drawingDocumentId,
        sessionId: record.photo.routes.drawpileSessionUlid, problemId: record.problem.problemId,
        layerId: String(record.problem.layerId), leaseId: record.leaseId,
        allowedOperation: "ROUTE_GESTURE_V1", preset: record.preset });
      record.consumed = true;
      return send(response, 200, { status: "auth", token });
    }
    const match = url.pathname.match(/^\/api\/v6\/rockdev\/editor-launches\/([0-9a-f-]+)\/presentation$/u);
    if (match && request.method === "GET") {
      if (workflows) return send(response, 200, await workflows.editorPresentation(actor, match[1]));
      const record = launches.get(match[1]);
      if (!record || record.expiresAt.getTime() <= Date.now()) {
        return send(response, 404, { error: "launch expired" });
      }
      return send(response, 200, RockdevEditorPresentationSchema.parse({ schemaVersion: 1,
        contract: "topomare.rockdev.editor-presentation.v1", launchId: match[1],
        targetProblemId: record.problem.problemId,
        layers: record.photo.routes.problems.map((problem) => ({ problemId: problem.problemId,
          layerId: problem.layerId, stableCode: problem.stableCode,
          presentationName: problem.presentationName })) }));
    }
    return send(response, 404, { error: "fixture route not found" });
  } catch (error) {
    send(response, 500, { error: error instanceof Error ? error.message : "fixture failed" });
  }
});
server.on("upgrade", (request, socket, head) => {
  if (request.headers.host !== "rockdevdraw.topomare.de" ||
      !request.url?.startsWith("/drawpile-web/ws")) {
    socket.destroy(); return;
  }
  const upstream = http.request({ host: "127.0.0.1", port: webPort, path: request.url,
    headers: { ...request.headers, host: "rockdevdraw.topomare.de" } });
  upstream.on("upgrade", (reply, upstreamSocket, upstreamHead) => {
    const headers = Object.entries(reply.headers).flatMap(([name, value]) =>
      (Array.isArray(value) ? value : [value]).map((part) => `${name}: ${part}\r\n`)).join("");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\n${headers}\r\n`);
    if (head.length) upstreamSocket.write(head);
    if (upstreamHead.length) socket.write(upstreamHead);
    socket.pipe(upstreamSocket);
    upstreamSocket.pipe(socket);
    socket.on("close", () => upstreamSocket.destroy());
    upstreamSocket.on("close", () => socket.destroy());
  });
  upstream.on("response", (reply) => {
    socket.write(`HTTP/1.1 ${reply.statusCode ?? 502} ${reply.statusMessage ?? "Bad Gateway"}\r\nConnection: close\r\n\r\n`);
    reply.pipe(socket);
  });
  upstream.on("error", () => socket.destroy());
  upstream.end();
});
server.listen(port, "127.0.0.1", () => process.stdout.write(`https://127.0.0.1:${port}\n`));

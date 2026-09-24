import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import { runInNewContext } from "node:vm";
import test from "node:test";

const script = await readFile(new URL("./drawpile-auth/handoff.js", import.meta.url), "utf8");
const username = "tm_0000000000000000001";
const origin = "https://rockdev.topomare.de";
const parentOrigin = "https://rockdevdraw.topomare.de";
const launchId = "11111111-1111-4111-8111-111111111111";
const problemId = "22222222-2222-4222-8222-222222222222";
const presentation = { schemaVersion: 1, contract: "topomare.rockdev.editor-presentation.v1",
  launchId, targetProblemId: problemId,
  layers: [{ problemId, layerId: 257, stableCode: "R000001", presentationName: "North arête" }] };

async function harness(pageOrigin = origin, identityStatus = 200) {
  const messages = [], requests = [], listeners = {};
  const status = { textContent: "", setAttribute() {} };
  const parent = { postMessage(message, target) { messages.push({ message, target }); } };
  runInNewContext(script, {
    Headers, URLSearchParams,
    document: { cookie: "__Host-topomare-csrf=test-csrf", querySelector: () => status },
    window: { parent, location: { origin: pageOrigin, search: `?launch=${launchId}` }, addEventListener(type, handler) { listeners[type] = handler; } },
    fetch: async (path, init) => {
      requests.push({ path, init });
      return path.endsWith("/identity")
        ? { ok: identityStatus === 200, status: identityStatus, json: async () => ({ username }) }
        : path.endsWith("/presentation")
          ? { ok: true, json: async () => presentation }
          : { ok: true, json: async () => ({ status: "auth", token: "test-signed-token" }) };
    },
  });
  await new Promise(resolve => setImmediate(resolve));
  return { parent, messages, requests, listeners, status };
}

test("handoff uses the RockDev host session and accepts only its exact editor parent", async () => {
  const h = await harness();
  assert.equal(h.requests[0].init.credentials, "same-origin");
  assert.equal(h.requests[0].init.method, undefined);
  assert.equal(h.requests[0].init.headers.get("x-topomare-csrf"), null);
  assert.equal(h.messages[0].target, parentOrigin);
  assert.equal(h.messages[0].message.username, username);
  const data = { type: "auth-authenticate", args: { group: "rockdev-drawers", nonce: "1234", s: "server" } };
  for (const event of [
    { origin, source: h.parent, data },
    { origin: "https://hostile.invalid", source: h.parent, data },
    { origin: parentOrigin, source: {}, data },
  ]) await h.listeners.message(event);
  assert.equal(h.requests.length, 1);
  await h.listeners.message({ origin: parentOrigin, source: h.parent, data });
  assert.equal(h.requests.length, 3);
  assert.equal(h.requests[1].init.headers.get("x-topomare-csrf"), "test-csrf");
  assert.deepEqual(JSON.parse(h.requests[1].init.body), {
    username, nonce: "1234", group: "rockdev-drawers", launchId, session: "server",
  });
  assert.equal(h.messages[1].target, parentOrigin);
  assert.equal(h.messages[1].message.token, "test-signed-token");
  assert.deepEqual(h.messages[1].message.presentation, presentation);
  assert.equal(h.requests[2].path,
    `/api/v6/rockdev/editor-launches/${launchId}/presentation`);
});

test("handoff refuses to request credentials from the drawing host", async () => {
  const h = await harness(parentOrigin);
  assert.equal(h.requests.length, 0);
  assert.match(h.status.textContent, /Open the topo editor from RockDev/);
});

test("a missing RockDev session cannot initiate Drawpile authentication", async () => {
  const h = await harness(origin, 401);
  assert.equal(h.requests.length, 1);
  assert.equal(h.messages.length, 0);
  assert.equal(h.listeners.message, undefined);
  assert.match(h.status.textContent, /401/);
});

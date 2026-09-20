import assert from "node:assert/strict";
import { createServer } from "node:http";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { bootstrapDrawpile } from "./bootstrap.mjs";

test("Drawpile web entry preserves the selected session through its root redirect", async () => {
  const nginx = await readFile(new URL("./nginx.conf", import.meta.url), "utf8");
  assert.match(nginx, /return 302 https:\/\/rockdevdraw\.topomare\.de\/drawpile\/\$is_args\$args;/u);
});

test("production bootstrap rejects a missing or noncanonical external-auth public key", async () => {
  for (const externalAuthPublicKey of [undefined, "invalid", Buffer.alloc(31).toString("base64")]) {
    await assert.rejects(bootstrapDrawpile({
      adminPassword: "A".repeat(48), accountPassword: "B".repeat(48), externalAuthPublicKey,
    }), /drawpile_bootstrap_external_auth_public_key_invalid/u);
  }
});

test("production bootstrap applies exact policy and sole service account", async () => {
  let policy;
  let accounts = [];
  const server = createServer((request, response) => {
    assert.match(request.headers.authorization ?? "", /^Basic /u);
    const chunks = [];
    request.on("data", (chunk) => chunks.push(chunk));
    request.on("end", () => {
      const body = chunks.length === 0 ? undefined : JSON.parse(Buffer.concat(chunks).toString("utf8"));
      let result;
      if (request.url === "/api/status" && request.method === "GET") result = { sessions: 0 };
      else if (request.url === "/api/server" && request.method === "PUT") {
        policy = body;
        result = { ...body, idleTimeLimit: 0, emptySessionLingerTime: 30 };
      } else if (request.url === "/api/accounts?v=2" && request.method === "GET") {
        result = { accounts };
      } else if (request.url === "/api/accounts" && request.method === "POST") {
        accounts = [{ id: 1, username: body.username, locked: body.locked, flags: body.flags }];
        result = accounts[0];
      } else {
        response.writeHead(404).end();
        return;
      }
      const bytes = Buffer.from(JSON.stringify(result));
      response.writeHead(200, {
        "content-type": "application/json",
        "content-length": String(bytes.byteLength),
      }).end(bytes);
    });
  });
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(27780, "127.0.0.1", resolvePromise);
  });
  try {
    const result = await bootstrapDrawpile({
      adminPassword: "A".repeat(48),
      accountPassword: "B".repeat(48),
      externalAuthPublicKey: Buffer.alloc(32, 3).toString("base64"),
      executable: "/bin/true",
      stateRoot: "/var/lib/drawpile",
    });
    assert.equal(result.serverPolicy, "deny-by-default");
    assert.equal(accounts.length, 1);
    assert.equal(accounts[0].username, "topomare-agent");
    assert.equal(accounts[0].flags, "HOST,PERSIST,WEBSESSION");
    assert.deepEqual(policy, {
      allowGuests: false,
      allowGuestHosts: false,
      allowGuestWeb: false,
      allowGuestWebSession: false,
      allowGuestWebHosts: false,
      invites: false,
      forceNsfm: false,
      idleTimeLimit: "0",
      allowIdleOverride: false,
      unlistedHostPolicy: "",
      emptySessionLingerTime: "30s",
      extauth: true,
      extauthkey: Buffer.alloc(32, 3).toString("base64"),
      extauthgroup: "rockdev-drawers",
      extauthfallback: false,
      extauthmod: false,
      extauthhost: false,
      extauthbanexempt: false,
      extauthghosts: false,
      extauthweb: true,
      extauthwebsession: false,
      extauthpersist: false,
      extauthwebhost: false,
    });
  } finally {
    await new Promise((resolvePromise) => server.close(resolvePromise));
  }
});

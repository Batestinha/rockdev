#!/usr/bin/env node

import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

const MAX_SECRET_BYTES = 4096;
const MAX_RESPONSE_BYTES = 64 * 1024;
const ADMIN_USERNAME = "topomare-bootstrap";
const ACCOUNT_USERNAME = "topomare-agent";
const ACCOUNT_FLAGS = ["HOST", "PERSIST", "WEBSESSION"];
const EXTERNAL_AUTH_POLICY = Object.freeze({
  extauth: true,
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
const SERVER_POLICY = Object.freeze({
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
});

function invariant(condition, code) {
  if (!condition) throw new Error(code);
}

async function readPrivateSecret(path) {
  invariant(isAbsolute(path), "drawpile_bootstrap_secret_path_invalid");
  const handle = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const metadata = await handle.stat();
    invariant(metadata.isFile(), "drawpile_bootstrap_secret_not_regular");
    invariant((metadata.mode & 0o7777) === 0o600, "drawpile_bootstrap_secret_mode_invalid");
    invariant(metadata.size >= 32 && metadata.size <= MAX_SECRET_BYTES,
      "drawpile_bootstrap_secret_size_invalid");
    const secret = (await handle.readFile("utf8")).trim();
    invariant(/^[A-Za-z0-9._~-]{32,255}$/u.test(secret),
      "drawpile_bootstrap_secret_value_invalid");
    return secret;
  } finally {
    await handle.close();
  }
}

async function readBoundedJson(response, code) {
  const declaredLength = response.headers.get("content-length");
  if (declaredLength !== null) {
    const length = Number(declaredLength);
    invariant(Number.isSafeInteger(length) && length >= 0 && length <= MAX_RESPONSE_BYTES,
      `${code}_response_size_invalid`);
  }
  invariant(response.body !== null, `${code}_response_body_missing`);
  const reader = response.body.getReader();
  const chunks = [];
  let length = 0;
  try {
    while (true) {
      const next = await reader.read();
      if (next.done) break;
      length += next.value.byteLength;
      if (length > MAX_RESPONSE_BYTES) {
        await reader.cancel().catch(() => undefined);
        throw new Error(`${code}_response_too_large`);
      }
      chunks.push(next.value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(length);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  try {
    return JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    throw new Error(`${code}_response_invalid_json`);
  }
}

function policyIsExact(value, externalAuthPublicKey) {
  return value !== null && typeof value === "object" &&
    value.allowGuests === false && value.allowGuestHosts === false &&
    value.allowGuestWeb === false && value.allowGuestWebSession === false &&
    value.allowGuestWebHosts === false && value.invites === false &&
    value.forceNsfm === false && value.idleTimeLimit === 0 &&
    value.allowIdleOverride === false && value.unlistedHostPolicy === "" &&
    value.emptySessionLingerTime === 30 &&
    value.extauthkey === externalAuthPublicKey &&
    Object.entries(EXTERNAL_AUTH_POLICY).every(([key, expected]) => value[key] === expected);
}

function accountIsExact(value) {
  if (value === null || typeof value !== "object") return false;
  const flags = typeof value.flags === "string"
    ? value.flags.split(",").map((flag) => flag.toUpperCase()).sort()
    : [];
  return value.username === ACCOUNT_USERNAME && value.locked === false &&
    JSON.stringify(flags) === JSON.stringify([...ACCOUNT_FLAGS].sort());
}

async function waitForServer(request) {
  for (let attempt = 0; attempt < 120; attempt += 1) {
    try {
      await request("status", { code: "drawpile_bootstrap_status" });
      return;
    } catch {
      await new Promise((resolvePromise) => setTimeout(resolvePromise, 250));
    }
  }
  throw new Error("drawpile_bootstrap_admin_unavailable");
}

export async function bootstrapDrawpile({
  adminPassword,
  accountPassword,
  externalAuthPublicKey,
  executable = "/usr/local/bin/drawpile-srv",
  stateRoot = "/var/lib/drawpile",
} = {}) {
  invariant(/^[A-Za-z0-9._~-]{32,255}$/u.test(adminPassword ?? ""),
    "drawpile_bootstrap_admin_password_invalid");
  invariant(/^[A-Za-z0-9._~-]{32,255}$/u.test(accountPassword ?? ""),
    "drawpile_bootstrap_account_password_invalid");
  invariant(typeof externalAuthPublicKey === "string" &&
    /^[A-Za-z0-9+/]{43}=$/u.test(externalAuthPublicKey) &&
    Buffer.from(externalAuthPublicKey, "base64").toString("base64") === externalAuthPublicKey,
    "drawpile_bootstrap_external_auth_public_key_invalid");
  const databasePath = resolve(stateRoot, "config.db");
  const sessionsPath = resolve(stateRoot, "sessions");
  invariant(databasePath.startsWith(`${resolve(stateRoot)}/`) &&
    sessionsPath.startsWith(`${resolve(stateRoot)}/`), "drawpile_bootstrap_state_root_invalid");

  const server = spawn(executable, [
    "--sessions", sessionsPath,
    "--database", databasePath,
    "--listen", "127.0.0.1",
    "--port", "27750",
    "--websocket-listen", "127.0.0.1",
    "--websocket-port", "27751",
    "--extauth", "https://rockdevdraw.topomare.de/drawpile-auth/",
    "--web-admin-port", "27780",
    "--web-admin-access", "all",
  ], {
    env: { ...process.env, DRAWPILESRV_WEB_ADMIN_AUTH: `${ADMIN_USERNAME}:${adminPassword}` },
    stdio: ["ignore", "inherit", "inherit"],
  });
  const exited = new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.once("exit", (code, signal) => resolvePromise({ code, signal }));
  });
  const authorization = `Basic ${Buffer.from(`${ADMIN_USERNAME}:${adminPassword}`, "utf8").toString("base64")}`;
  const request = async (path, { method = "GET", body, code }) => {
    const response = await fetch(`http://127.0.0.1:27780/api/${path}`, {
      method,
      headers: {
        accept: "application/json",
        authorization,
        ...(body === undefined ? {} : { "content-type": "application/json" }),
      },
      ...(body === undefined ? {} : { body: JSON.stringify(body) }),
      redirect: "error",
      signal: AbortSignal.timeout(2_000),
    });
    invariant(response.ok, `${code}_http_${response.status}`);
    return readBoundedJson(response, code);
  };

  try {
    await waitForServer(request);
    const policy = await request("server", {
      method: "PUT",
      body: { ...SERVER_POLICY, ...EXTERNAL_AUTH_POLICY, extauthkey: externalAuthPublicKey },
      code: "drawpile_bootstrap_policy",
    });
    invariant(policyIsExact(policy, externalAuthPublicKey), "drawpile_bootstrap_policy_not_exact");

    const inventory = await request("accounts?v=2", {
      code: "drawpile_bootstrap_accounts",
    });
    invariant(inventory !== null && typeof inventory === "object" &&
      Array.isArray(inventory.accounts), "drawpile_bootstrap_accounts_invalid");
    const matches = inventory.accounts.filter((account) =>
      typeof account?.username === "string" &&
      account.username.toLowerCase() === ACCOUNT_USERNAME);
    invariant(matches.length <= 1, "drawpile_bootstrap_account_ambiguous");
    const mutation = {
      username: ACCOUNT_USERNAME,
      password: accountPassword,
      locked: false,
      flags: ACCOUNT_FLAGS.join(","),
    };
    const account = matches.length === 0
      ? await request("accounts", {
          method: "POST", body: mutation, code: "drawpile_bootstrap_account_create",
        })
      : await request(`accounts/${String(matches[0].id)}`, {
          method: "PUT", body: mutation, code: "drawpile_bootstrap_account_update",
        });
    invariant(accountIsExact(account), "drawpile_bootstrap_account_not_exact");

    const verified = await request("accounts?v=2", {
      code: "drawpile_bootstrap_accounts_verify",
    });
    invariant(verified !== null && typeof verified === "object" &&
      Array.isArray(verified.accounts) && verified.accounts.length === 1 &&
      accountIsExact(verified.accounts[0]), "drawpile_bootstrap_local_authority_not_exact");
  } finally {
    if (server.exitCode === null && server.signalCode === null) server.kill("SIGTERM");
    const result = await Promise.race([
      exited,
      new Promise((resolvePromise) => setTimeout(() => resolvePromise(null), 5_000)),
    ]);
    if (result === null && server.exitCode === null && server.signalCode === null) {
      server.kill("SIGKILL");
      await exited;
    }
  }
  return {
    schemaVersion: "rockdev.drawpile-production-bootstrap.v1",
    serverPolicy: "deny-by-default",
    localAccount: ACCOUNT_USERNAME,
    flags: ACCOUNT_FLAGS,
  };
}

async function main() {
  const adminPath = process.env.ROCKDEV_DRAWPILE_BOOTSTRAP_ADMIN_PASSWORD_FILE;
  const accountPath = process.env.ROCKDEV_DRAWPILE_BOOTSTRAP_ACCOUNT_PASSWORD_FILE;
  invariant(adminPath !== undefined && accountPath !== undefined,
    "drawpile_bootstrap_secret_environment_missing");
  const result = await bootstrapDrawpile({
    adminPassword: await readPrivateSecret(adminPath),
    accountPassword: await readPrivateSecret(accountPath),
    externalAuthPublicKey: process.env.ROCKDEV_DRAWPILE_EXTAUTH_PUBLIC_KEY,
  });
  process.stdout.write(`${JSON.stringify(result)}\n`);
}

if (process.argv[1] && fileURLToPath(import.meta.url) === resolve(process.argv[1])) {
  await main();
}

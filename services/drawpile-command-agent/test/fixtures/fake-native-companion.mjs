#!/usr/bin/env node
import { readFileSync, statSync } from "node:fs";

const expectedCertificate = readFileSync(
  new URL("./test-tls-certificate.pem", import.meta.url),
  "utf8",
);

const operation = process.argv[2];
const envelope = JSON.parse(readFileSync(3, "utf8"));
const accountPassword = operation === "probe" ? "" : readFileSync(4, "utf8");
const operatorRoot = operation === "probe" ? "" : readFileSync(5, "utf8");
const certificate = readFileSync(7, "utf8");
if (
  process.argv.length !== 3 ||
  !["probe", "provision", "route-layer", "route-layer-rename", "export-freeze"].includes(operation) ||
  (operation === "probe"
    ? accountPassword !== "" || operatorRoot !== ""
    : accountPassword !== "fake-account-password-12345" ||
      operatorRoot !== "fake-operator-root-12345678901234567890") ||
  certificate !== expectedCertificate ||
  !/^\/tmp\/topomare-command-agent-[A-Za-z0-9]+$/u.test(process.env.HOME ?? "") ||
  process.env.XDG_CONFIG_HOME !== `${process.env.HOME}/config` ||
  process.env.XDG_CACHE_HOME !== `${process.env.HOME}/cache` ||
  (statSync(process.env.HOME).mode & 0o777) !== 0o700 ||
  Object.values(process.env).some((value) =>
    [accountPassword, operatorRoot, certificate].some(
      (secret) => secret.length > 0 && value?.includes(secret),
    ),
  )
) {
  process.exit(71);
}

const request = envelope.request;
let response;
if (operation === "probe") {
  if (
    Object.keys(envelope).sort().join("\0") !==
      ["operation", "requiredServerCapability", "schemaVersion", "server"].join("\0") ||
    envelope.operation !== "probe" ||
    envelope.requiredServerCapability !== "topomare-durable-sync-v1" ||
    envelope.server.url !== "drawpile://drawpile-srv:27750" ||
    envelope.server.accountUsername !== "topomare-agent"
  ) {
    process.exit(70);
  }
  response = {
    schemaVersion: 1,
    operation: "probe",
    status: "succeeded",
    serverCapability: "topomare-durable-sync-v1",
  };
} else if (operation === "provision") {
  const pixels = readFileSync(6);
  if (
    envelope.operation !== "provision" ||
    envelope.server.url !== "drawpile://drawpile-srv:27750" ||
    envelope.server.accountUsername !== "topomare-agent" ||
    pixels.length !== envelope.background.rgbaByteLength
  ) {
    process.exit(72);
  }
  response = {
    schemaVersion: 1,
    operation: "provision",
    status: "succeeded",
    drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
    photoLayerId: 1,
  };
} else if (operation === "route-layer" || operation === "route-layer-rename") {
  if (
    envelope.operation !== operation ||
    envelope.provisionEvidence.sessionAlias !== "topo-0000000000000000001" ||
    envelope.provisionEvidence.photoLayerId !== 1 ||
    envelope.server.url !== "drawpile://drawpile-srv:27750" ||
    envelope.server.accountUsername !== "topomare-agent"
  ) {
    process.exit(73);
  }
  response = {
    schemaVersion: 1,
    operation,
    status: "succeeded",
    drawpileLayerId: 2,
  };
} else {
  if (
    envelope.operation !== "export-freeze" ||
    envelope.request.commandTopic !== "drawpile.export.freeze" ||
    envelope.request.lineMappings.length !== 1 ||
    envelope.request.lineMappings[0].drawpileLayerId !== 2 ||
    envelope.server.url !== "drawpile://drawpile-srv:27750" ||
    envelope.server.accountUsername !== "topomare-agent" ||
    !/^[a-f0-9]{64}$/u.test(envelope.server.certificateSha256)
  ) {
    process.exit(74);
  }
  const session = envelope.request.drawpileSessionUlid;
  const nonce = envelope.request.exportNonce;
  response = {
    schemaVersion: 1,
    operation: "export-freeze",
    status: "succeeded",
    drawpileSessionUlid: session,
    exportNonce: nonce,
    recordingFileName: `.topomare-export-${session}-${nonce}.dprec`,
    recordingByteSize: 4096,
    recordingSha256: "a".repeat(64),
    policyBindingSha256: "b".repeat(64),
    resetStartId: 1,
    firstHistoryPosition: 0,
    historyPosition: 27,
    sealedAt: "2026-08-25T12:00:00.000Z",
    durableSynchronized: true,
    editingFrozen: true,
  };
}
process.stdout.write(JSON.stringify(response));

#!/usr/bin/env node
// Bind two synthetic problem layers to a real, already provisioned Drawpile session.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import { DrawpileRouteLayerAgentRequestSchema, DrawpileSessionUlidSchema,
  drawpileRouteLayerName } from "@topomare/rockdev-contracts";
import { postgresJsonbText, sha256Hex, verifyCommandIdentity } from
  "../../services/drawpile-command-agent/src/identity.ts";
import { buildNativeRouteLayerEnvelope } from
  "../../services/drawpile-command-agent/src/native-contract.ts";

const [directory, sessionInput, bindingPath] = process.argv.slice(2);
assert(directory && isAbsolute(directory) && resolve(directory).startsWith("/tmp/"),
  "usage: node --import tsx scripts/tests/create-scoped-editor-routes.mjs /tmp/fixture-directory SESSION_ULID [/tmp/binding.json]");
assert(!bindingPath || isAbsolute(bindingPath) && resolve(bindingPath).startsWith("/tmp/"));
const drawpileSessionUlid = DrawpileSessionUlidSchema.parse(sessionInput);
const metadata = JSON.parse(await readFile(`${directory}/metadata.json`, "utf8"));
const binding = bindingPath ? JSON.parse(await readFile(bindingPath, "utf8")) : undefined;
if(binding)assert(Array.isArray(binding.problems)&&binding.problems.length===2);
const provisionEvidence = {
  sessionAlias: metadata.sessionAlias, photoLayerId: 1,
  backgroundPixelSha256: metadata.backgroundPixelSha256,
  adminDescriptionSha256: metadata.adminDescriptionSha256,
  bootstrapContractSha256: metadata.bootstrapContractSha256,
};
const problems = [];
for (const [index, defaultName] of ["North arete", null].entries()) {
  const selected=binding?.problems[index];
  const name=selected?.name??defaultName;
  const lineId = selected?.lineId??randomUUID();
  const semanticLayerId = selected?.semanticLayerId??randomUUID();
  const stableCode = selected?.stableCode??`R${String(index + 1).padStart(6, "0")}`;
  for(const value of [lineId,semanticLayerId])assert.match(value,/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u);
  assert.match(stableCode,/^R[0-9]{3,}$/u);
  const label = name ?? stableCode;
  const layerName = drawpileRouteLayerName(stableCode, label);
  const idempotencyKey = `drawpile-layer:${lineId}`;
  const payload = {
    drawingDocumentId: metadata.drawingDocumentId, lineId, stableCode,
    semanticLayerId, label, layerName,
    brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY", idempotencyKey,
  };
  const request = DrawpileRouteLayerAgentRequestSchema.parse({
    schemaVersion: 1, commandTopic: "drawpile.route_layer.create", idempotencyKey,
    payloadSha256: sha256Hex(postgresJsonbText(payload)),
    drawingDocumentId: metadata.drawingDocumentId, drawpileSessionUlid,
    lineId, semanticLayerId, stableCode, label, layerName,
    brushPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
  });
  verifyCommandIdentity(request);
  const envelope = buildNativeRouteLayerEnvelope(request, provisionEvidence);
  await writeFile(`${directory}/route-${index + 1}.json`, JSON.stringify(envelope),
    { mode: 0o644, flag: "wx" });
  problems.push({ problemId: lineId, stableCode, name,
    presentationName: name ?? `Problem ${stableCode}`, routeFile: `route-${index + 1}.json` });
}
await writeFile(`${directory}/routes.json`, JSON.stringify({ drawpileSessionUlid, problems }, null, 2) + "\n",
  { mode: 0o644, flag: "wx" });
process.stdout.write(`${directory}/routes.json\n`);

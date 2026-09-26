#!/usr/bin/env node
// Produce disposable, nonsecret image and native provisioning inputs for a local Drawpile fixture.
import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { isAbsolute, resolve } from "node:path";
import sharp from "sharp";
import { DrawpileDocumentProvisionAgentRequestSchema } from "@topomare/rockdev-contracts";
import { decodeCanonicalImage } from "@topomare/rockdev-pixel-decoder";
import { postgresJsonbText, sha256Hex, verifyCommandIdentity } from
  "../../services/drawpile-command-agent/src/identity.ts";
import { buildNativeProvisionEnvelope } from
  "../../services/drawpile-command-agent/src/native-contract.ts";

const output = process.argv[2];
const bindingPath = process.argv[3];
assert(output && isAbsolute(output) && resolve(output).startsWith("/tmp/"),
  "usage: node --import tsx scripts/tests/create-scoped-editor-photo.mjs /tmp/new-fixture-directory [/tmp/binding.json]");
assert(!bindingPath || isAbsolute(bindingPath) && resolve(bindingPath).startsWith("/tmp/"));
await mkdir(output, { mode: 0o755 });

const width = 600;
const height = 400;
const rgba = Buffer.alloc(width * height * 4);
for (let y = 0; y < height; y += 1) {
  for (let x = 0; x < width; x += 1) {
    const i = (y * width + x) * 4;
    const gray = 100 + ((x * 7 + y * 11 + (x * y) % 31) % 49);
    rgba[i] = gray + 5;
    rgba[i + 1] = gray;
    rgba[i + 2] = gray - 6;
    rgba[i + 3] = 255;
  }
}
const photo = await sharp(rgba, { raw: { width, height, channels: 4 } }).png().toBuffer();
const decoded = await decodeCanonicalImage(photo, 1_000_000);
const binding = bindingPath ? JSON.parse(await readFile(bindingPath, "utf8")) : undefined;
const drawingDocumentId = binding?.drawingDocumentId ?? randomUUID();
const photoId = binding?.photoId ?? randomUUID();
const backgroundBlobId = binding?.backgroundBlobId ?? randomUUID();
for (const value of [drawingDocumentId, photoId, backgroundBlobId])
  assert.match(value, /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/u);
const backgroundBlobSha256 = createHash("sha256").update(photo).digest("hex");
const adminDescription = `topomare-topo-v2 document=${drawingDocumentId} photo=${photoId} ` +
  `backgroundPixelSha256=${decoded.canonicalPixelSha256} resetThreshold=0 lockedBackground=true`;
const bootstrapContract = {
  schemaVersion: 2, drawingDocumentId, photoId, backgroundBlobId, backgroundBlobSha256,
  backgroundPixelSha256: decoded.canonicalPixelSha256,
  sessionAlias: `topo-${drawingDocumentId.replaceAll("-", "").slice(0, 19)}`,
  adminDescription, adminDescriptionSha256: sha256Hex(adminDescription), resetThreshold: 0,
  photoLayer: { role: "PHOTO", position: "BOTTOM", writePolicy: "OPERATOR_ONLY", locked: true },
  routeLayerPolicy: "AUTHENTICATED_ROUTE_BRUSH_ONLY",
  annotationPolicy: "REJECT_AT_EXPORT", putImagePolicy: "OPERATOR_ONLY",
};
const bootstrapContractSha256 = sha256Hex(postgresJsonbText(bootstrapContract));
const idempotencyKey = `drawpile-provision:${drawingDocumentId}`;
const payload = { drawingDocumentId, photoId, backgroundBlobId, backgroundBlobSha256,
  backgroundPixelSha256: decoded.canonicalPixelSha256, idempotencyKey,
  bootstrapContract, bootstrapContractSha256 };
const request = DrawpileDocumentProvisionAgentRequestSchema.parse({
  schemaVersion: 1, commandTopic: "drawpile.document.provision", idempotencyKey,
  payloadSha256: sha256Hex(postgresJsonbText(payload)), drawingDocumentId,
  bootstrapContract, bootstrapContractSha256,
  backgroundReadAuthorization: { photoId,
    objectKey: `sha256/${backgroundBlobSha256.slice(0, 2)}/${backgroundBlobSha256}`,
    sha256: backgroundBlobSha256,
    url: `https://media.invalid/v1/objects/${backgroundBlobSha256}`,
    expiresAt: "2099-01-01T00:00:00.000Z" },
});
verifyCommandIdentity(request);
const envelope = buildNativeProvisionEnvelope(request, decoded);
await Promise.all([
  writeFile(`${output}/photo.png`, photo, { mode: 0o644 }),
  writeFile(`${output}/pixels.rgba`, decoded.pixels, { mode: 0o644 }),
  writeFile(`${output}/provision.json`, JSON.stringify(envelope), { mode: 0o644 }),
  writeFile(`${output}/metadata.json`, JSON.stringify({
    drawingDocumentId, photoId, backgroundBlobId, backgroundBlobSha256,
    backgroundPixelSha256: decoded.canonicalPixelSha256, bootstrapContractSha256,
    adminDescriptionSha256: bootstrapContract.adminDescriptionSha256,
    sessionAlias: bootstrapContract.sessionAlias, width, height,
  }, null, 2) + "\n", { mode: 0o644 }),
]);
process.stdout.write(`${output}\n`);

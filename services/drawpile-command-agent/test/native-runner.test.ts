import { DrawpileRouteLayerRenameAgentRequestSchema } from "@topomare/rockdev-contracts";
import { postgresJsonbText, sha256Hex } from "../src/identity.js";
import { readFile, readdir } from "node:fs/promises";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import {
  NativeRunnerUnavailableError,
  SubprocessNativeRunner,
} from "../src/native-runner.js";
import {
  buildNativeProvisionEnvelope,
  buildNativeRevisionCheckpointEnvelope,
  buildNativeRouteLayerEnvelope,
} from "../src/native-contract.js";
import { exportFreezeFixture, provisionFixture, routeFixture } from "./fixtures.js";

const fakeExecutable = fileURLToPath(
  new URL("./fixtures/fake-native-companion.mjs", import.meta.url),
);
const descendantExecutable = fileURLToPath(
  new URL("./fixtures/fake-native-descendant.mjs", import.meta.url),
);

describe("native Drawpile subprocess boundary", () => {
  it("probes the exact durable-sync greeting without credential fds", async () => {
    // A cold Node fixture can take several seconds to spawn on a shared runner.
    await expect(createRunner(fakeExecutable, 8_000).probeServerCapability()).resolves.toBe(
      "topomare-durable-sync-v1",
    );
  }, 10_000);

  it("uses operation-only argv and anonymous fd3-fd7 provision inputs", async () => {
    const fixture = await provisionFixture();
    const runner = createRunner();
    await expect(runner.provision(fixture.request, fixture.decoded)).resolves.toEqual(
      fixture.response,
    );
  });

  it("passes strict route request and persisted provision evidence without fd6 data", async () => {
    const provision = await provisionFixture();
    const route = routeFixture();
    const runner = createRunner();
    await expect(
      runner.createRouteLayer(route.request, {
        sessionAlias: provision.response.sessionAlias,
        photoLayerId: provision.response.photoLayerId,
        backgroundBlobSha256: provision.response.backgroundBlobSha256,
        backgroundPixelSha256: provision.response.backgroundPixelSha256,
        adminDescriptionSha256: provision.response.adminDescriptionSha256,
        bootstrapContractSha256: provision.response.bootstrapContractSha256,
      }),
    ).resolves.toEqual(route.response);
  });

  it("binds and freezes the exact line set into one immutable sealed cut", async () => {
    const provision = await provisionFixture();
    const fixture = await exportFreezeFixture();
    const runner = createRunner();
    await expect(runner.freezeExport(fixture.request, {
      sessionAlias: provision.response.sessionAlias,
      photoLayerId: provision.response.photoLayerId,
      backgroundBlobSha256: provision.response.backgroundBlobSha256,
      backgroundPixelSha256: provision.response.backgroundPixelSha256,
      adminDescriptionSha256: provision.response.adminDescriptionSha256,
      bootstrapContractSha256: provision.response.bootstrapContractSha256,
    })).resolves.toEqual(fixture.response);
  });

  it("enforces its deadline when a descendant inherits native output pipes", async () => {
    const fixture = await provisionFixture();
    const runner = createRunner(descendantExecutable, 100);
    const started = Date.now();
    await expect(runner.provision(fixture.request, fixture.decoded)).rejects.toBeInstanceOf(
      NativeRunnerUnavailableError,
    );
    expect(Date.now() - started).toBeLessThan(1_000);
    await expect(waitForNativeDescendantExit()).resolves.toBeUndefined();
  });

  it("refuses tampered alias and payload claims before constructing native fd3", async () => {
    const provision = await provisionFixture();
    expect(() => buildNativeProvisionEnvelope({
      ...provision.request,
      bootstrapContract: {
        ...provision.request.bootstrapContract,
        sessionAlias: "topo-0000000000000000002",
      },
    }, provision.decoded)).toThrow();

    const route = routeFixture();
    expect(() => buildNativeRouteLayerEnvelope({
      ...route.request,
      payloadSha256: "f".repeat(64),
    }, {
      sessionAlias: provision.response.sessionAlias,
      photoLayerId: provision.response.photoLayerId,
      backgroundBlobSha256: provision.response.backgroundBlobSha256,
      backgroundPixelSha256: provision.response.backgroundPixelSha256,
      adminDescriptionSha256: provision.response.adminDescriptionSha256,
      bootstrapContractSha256: provision.response.bootstrapContractSha256,
    })).toThrow();
  });

  it("constructs a non-freezing checkpoint for a topo with no active problem layers", async () => {
    const provision = await provisionFixture();
    const envelope = buildNativeRevisionCheckpointEnvelope({
      schemaVersion: 1,
      idempotencyKey: "drawing-revision:018fd3dd-7f55-7c33-b2c7-66c6f7f14d20:8",
      drawingDocumentId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
      drawpileSessionUlid: "01j5a7b8c9d0e1f2g3h4jkmnpq",
      requestedAt: "2026-09-21T12:00:00.000Z",
      activeLines: [],
      retainedLines: [{
        problemId: "118fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
        stableCode: "R004",
        semanticLayerId: "218fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
        drawpileLayerId: "257",
        metadataRevision: 3,
        active: false,
      }],
      attributedContributions:[{contributionId:"318fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
        actorUserId:"418fd3dd-7f55-7c33-b2c7-66c6f7f14d20",lineId:"118fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
        drawpileLayerId:258,recordingSha256:"a".repeat(64),
        layerName:"R004 contribution 418fd3dd-7f55-7c33-b2c7-66c6f7f14d20 318fd3dd",
        replayPolicy:"ATTRIBUTED_IMMUTABLE_BRUSH_BRANCH_V1"}],
    }, {
      sessionAlias: provision.response.sessionAlias,
      photoLayerId: provision.response.photoLayerId,
      backgroundBlobSha256: provision.response.backgroundBlobSha256,
      backgroundPixelSha256: provision.response.backgroundPixelSha256,
      adminDescriptionSha256: provision.response.adminDescriptionSha256,
      bootstrapContractSha256: provision.response.bootstrapContractSha256,
    }, readFileSync(new URL("./fixtures/test-tls-certificate.pem", import.meta.url)),
    new Map([["118fd3dd-7f55-7c33-b2c7-66c6f7f14d20", "R004 South ridge"]]));

    expect(envelope.operation).toBe("revision-checkpoint");
    expect(envelope.request.lineMappings).toEqual([expect.objectContaining({
      lineId: "118fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
      stableCode: "R004",
      layerName: "R004 South ridge",
      drawpileLayerId: 257,
    })]);
    expect(envelope.request.contributionMappings).toEqual([expect.objectContaining({drawpileLayerId:258,
      recordingSha256:"a".repeat(64),lineId:"118fd3dd-7f55-7c33-b2c7-66c6f7f14d20"})]);
  });
});

function createRunner(executablePath = fakeExecutable, timeoutMs = 2_000): SubprocessNativeRunner {
  return new SubprocessNativeRunner({
    executablePath,
    accountPassword: Buffer.from("fake-account-password-12345"),
    operatorRootSecret: Buffer.from("fake-operator-root-12345678901234567890"),
    serverCertificate: readFileSync(
      new URL("./fixtures/test-tls-certificate.pem", import.meta.url),
    ),
    timeoutMs,
    readinessTimeoutMs: timeoutMs,
  });
}

async function waitForNativeDescendantExit(): Promise<void> {
  for (let attempt = 0; attempt < 20; attempt += 1) {
    if (!(await nativeDescendantExists())) return;
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error("native descendant process group was not reaped");
}

async function nativeDescendantExists(): Promise<boolean> {
  const entries = await readdir("/proc", { withFileTypes: true });
  for (const entry of entries) {
    if (!entry.isDirectory() || !/^[0-9]+$/u.test(entry.name)) continue;
    try {
      if ((await readFile(`/proc/${entry.name}/comm`, "utf8")).trim() === "tm-native-child") {
        return true;
      }
    } catch {
      // A process may exit between directory enumeration and inspection.
    }
  }
  return false;
}

it("sends native rename with both exact titles and rejects a different native layer ID",async()=>{
 const route=routeFixture(),provision=await provisionFixture();
 const {brushPolicy:_,...base}=route.outboxPayload;
 const renameId="018fd3dd-7f55-7c33-b2c7-66c6f7f14d28";
 const payload={...base,renameId,idempotencyKey:`drawpile-rename:${renameId}`,newLabel:"New",newLayerName:"R000001 New"};
 const request=DrawpileRouteLayerRenameAgentRequestSchema.parse({...payload,schemaVersion:1,commandTopic:"drawpile.route_layer.rename",
   payloadSha256:sha256Hex(postgresJsonbText(payload)),drawpileLayerId:2,drawpileSessionUlid:route.request.drawpileSessionUlid});
 const evidence={sessionAlias:provision.response.sessionAlias,photoLayerId:1,
   backgroundBlobSha256:provision.response.backgroundBlobSha256,backgroundPixelSha256:provision.response.backgroundPixelSha256,
   adminDescriptionSha256:provision.response.adminDescriptionSha256,bootstrapContractSha256:provision.response.bootstrapContractSha256};
 const response=await createRunner().renameRouteLayer(request,evidence);
 expect(response).toMatchObject({status:"succeeded",commandTopic:"drawpile.route_layer.rename",renameId,layerName:request.layerName,
   newLayerName:request.newLayerName,drawpileLayerId:2,verification:{durableSynchronized:true,artworkUnchanged:true,accessPolicyUnchanged:true}});
 await expect(createRunner().renameRouteLayer({...request,drawpileLayerId:3},evidence)).rejects.toBeInstanceOf(NativeRunnerUnavailableError);
});

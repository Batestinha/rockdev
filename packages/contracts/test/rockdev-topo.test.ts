import { describe, expect, it } from "vitest";
import {
  CATALOG_MANAGED_REVISION_V1_CONTRACT,
  CatalogManagedRevisionRequestSchema,
  RockdevBrowseQuerySchema,
  RockdevProblemCreateRequestV2Schema,
  RockdevProblemUpdateRequestV2Schema,
  rockdevProblemPresentationName,
} from "../src/index.js";

const ID = "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20";

describe("field topo contracts", () => {
  it("accepts an unnamed problem, requires its description, and uses the stable-code fallback", () => {
    const input = {
      mutationId: ID,
      problemName: null,
      description: "Start matched on the rail and finish at the lip.",
      observedAt: "2026-09-21T12:00:00.000Z",
      characteristics: [],
    };
    expect(RockdevProblemCreateRequestV2Schema.parse(input).problemName).toBeNull();
    expect(rockdevProblemPresentationName(null, "R000001")).toBe("Problem R000001");
    expect(RockdevProblemCreateRequestV2Schema.safeParse({ ...input, description: " " }).success).toBe(false);
  });

  it("accepts edited problem characteristics and rejects duplicate or place-only keys", () => {
    const update = {
      mutationId: ID, expectedRevision: 1, problemName: "Route", gradeValue: null,
      description: "Start matched on the rail.",
      characteristics: [{ key: "LANDING", valueSchemaVersion: 1, value: { stars: 3 } }],
    };
    expect(RockdevProblemUpdateRequestV2Schema.safeParse(update).success).toBe(true);
    expect(RockdevProblemUpdateRequestV2Schema.safeParse({ ...update,
      characteristics: [update.characteristics[0], update.characteristics[0]] }).success).toBe(false);
    expect(RockdevProblemUpdateRequestV2Schema.safeParse({ ...update,
      characteristics: [{ key: "APPROACH_SAFETY", valueSchemaVersion: 1, value: { stars: 3 } }] }).success).toBe(false);
  });

  it("defaults Browse to active flat-path ordering", () => {
    expect(RockdevBrowseQuerySchema.parse({})).toEqual({ q: "", sort: "PATH_ASC", archive: "ACTIVE", limit: 50 });
  });

  it("keeps managed metadata nullable while requiring stable identity and description", () => {
    const request = {
      schemaVersion: 1,
      contract: CATALOG_MANAGED_REVISION_V1_CONTRACT,
      linkId: ID,
      idempotencyKey: "revision:1",
      sourceRevision: "revision:1",
      operations: [{
        operation: "PROBLEM_CREATE",
        rockdevProblemId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d21",
        boulderEntityId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d22",
        layerId: "17",
        visibility: "MEMBERS",
        problemName: null,
        stableCode: "R000001",
        grade: null,
        description: "Start low and finish at the top edge.",
        characteristics: [],
      },{operation:"TOPO_UPDATE",expectedCatalogVersion:1,render:{drawingRevisionId:"018fd3dd-7f55-7c33-b2c7-66c6f7f14d23",
        revisionNumber:1,source:{kind:"DRAWPILE_REVISION_PNG",drawingDocumentId:"018fd3dd-7f55-7c33-b2c7-66c6f7f14d24",
          drawingRevisionId:"018fd3dd-7f55-7c33-b2c7-66c6f7f14d23",revisionNumber:1,
          objectKey:`sha256/aa/${"a".repeat(64)}`,sha256:"a".repeat(64),byteSize:123,mimeType:"image/png",
          recordingPrefixSha256:"b".repeat(64),snapshotSha256:"c".repeat(64),lineMappingSha256:"d".repeat(64)}}}],
    };
    expect(CatalogManagedRevisionRequestSchema.parse(request).operations[0]).toMatchObject({ problemName: null });
    expect(CatalogManagedRevisionRequestSchema.safeParse({ ...request,
      operations: [{ ...request.operations[0], description: "" }] }).success).toBe(false);
  });
});

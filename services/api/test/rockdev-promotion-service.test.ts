import { describe, expect, it } from "vitest";
import {
  RockdevPromotionError,
} from "../src/rockdev/promotion-service.js";
import { derivePlacePromotionMedia } from "../src/rockdev/promotion-media.js";

const ids = {
  actor: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d01",
  snapshot: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d02",
  site: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d03",
  boulder: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d04",
  submission: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d05",
  photo: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d06",
  blob: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d07",
  drawing: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d08",
  drawingRevision: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d0c",
  line: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d09",
  semanticLayer: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d0a",
  bundle: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d0b",
};

function aggregate() {
  const observed = new Date("2026-08-17T12:00:00.000Z");
  return {
    photos: [{
      submission_id: ids.submission,
      boulder_id: ids.boulder,
      source_kind: "DIRECT" as const,
      source_project_id: null,
      source_feature_id: null,
      source_version: null,
      captured_at: observed,
      protected_photo_id: ids.photo,
      blob_id: ids.blob,
      blob_sha256: "1".repeat(64),
      canonical_pixel_sha256: "2".repeat(64),
      deleted_at: null,
      purged_at: null,
    }],
    drawings: [{
      id: ids.drawing,
      photo_id: ids.photo,
      state: "ACTIVE" as const,
      drawing_revision_id: ids.drawingRevision,
      revision_number: "7",
      recording_prefix_sha256: "5".repeat(64),
      snapshot_sha256: "6".repeat(64),
      rendered_png_sha256: "7".repeat(64),
      revision_verified_at: observed,
      verification_result:{activeLinePixelCounts:{[ids.line]:42}},
      editing_pending:false,
    }],
    lines: [{
      id: ids.line,
      drawing_document_id: ids.drawing,
      semantic_layer_id: ids.semanticLayer,
      drawpile_layer_id: "2",
      label: "Orange arete",
      stable_code: "LINE-0001",
      problem_name: null,
      grade_system: "Font",
      grade_value: "6B",
      description: "Start low and follow the arete.",
      metadata_revision: "4",
      target_catalog_entity_id: null,
      base_catalog_version: null,
      state: "ACTIVE" as const,
    }],
    exports: [{
      id: ids.bundle,
      drawing_document_id: ids.drawing,
      manifest_sha256: "3".repeat(64),
      bundle_sha256: "4".repeat(64),
      background_pixel_sha256: "2".repeat(64),
      rendered_png_sha256: "7".repeat(64),
      verified_at: observed,
      usable: true,
    }],
    mappings: [{
      bundle_id: ids.bundle,
      line_id: ids.line,
      semantic_layer_id: ids.semanticLayer,
      drawpile_layer_id: "2",
    }],
    characteristics:[{topo_line_id:ids.line,key:"LANDING",value_schema_version:1,
      payload:{stars:2}}],
  };
}

describe("Rockdev promotion snapshot derivation", () => {
  it('requires verified visible pixels on the problem layer and description, with optional metadata absent',()=>{
    const complete=aggregate();Object.assign(complete.lines[0]!,{problem_name:null,grade_system:null,grade_value:null});
    complete.characteristics=[];
    expect(()=>derivePlacePromotionMedia(complete,'MEMBERS')).not.toThrow();
    for(const mutate of [
      (a:ReturnType<typeof aggregate>)=>{a.lines[0]!.description=' \n\t';},
      (a:ReturnType<typeof aggregate>)=>{a.drawings[0]!.verification_result.activeLinePixelCounts[ids.line]=0;},
      (a:ReturnType<typeof aggregate>)=>{a.drawings[0]!.verification_result={activeLinePixelCounts:{} as Record<typeof ids.line,number>};},
      (a:ReturnType<typeof aggregate>)=>{a.drawings[0]!.editing_pending=true;},
    ]){const unfinished=aggregate();mutate(unfinished);
      expect(()=>derivePlacePromotionMedia(unfinished,'MEMBERS')).toThrowError(RockdevPromotionError);}
  });
  it("refuses an export from a different verified drawing revision", () => {
    const fixture=aggregate(); fixture.exports[0]!.rendered_png_sha256="8".repeat(64);
    expect(()=>derivePlacePromotionMedia(fixture,"MEMBERS")).toThrowError(RockdevPromotionError);
  });

  it("derives one Catalog problem and topo from one verified semantic layer", () => {
    const snapshot = derivePlacePromotionMedia(aggregate(),"MEMBERS");
    expect(snapshot.media).toMatchObject({
      photos: [{ id: ids.photo, blobId: ids.blob, drawingDocumentId: ids.drawing }],
      exports: [{ id: ids.bundle, lineIds: [ids.line] }],
    });
    expect(snapshot.changes).toEqual(expect.arrayContaining([
      expect.objectContaining({
        entityKind: "PROBLEM",
        name: null,
        description: "Start low and follow the arete.",
        characteristics:[{key:"LANDING",valueSchemaVersion:1,resolution:"DIRECT",value:{stars:2}}],
        localRef: `line:${ids.line}:problem`,
        boulder: { kind: "SOURCE", localRef: `place:${ids.boulder}` },
      }),
      expect.objectContaining({
        entityKind: "TOPO",
        origin: "ROCKDEV_DRAWPILE",
        drawingDocumentId: ids.drawing,
        drawingExportBundleId: ids.bundle,
        lines: [{
          problem: { kind: "SOURCE", localRef: `line:${ids.line}:problem` },
          layerId: ids.semanticLayer,
          label: "LINE-0001",
        }],
      }),
    ]));
  });

  it("refuses a nominal export whose line-to-layer mapping is not exact", () => {
    const invalid = aggregate();
    invalid.mappings = [];
    expect(() =>
      derivePlacePromotionMedia(invalid,"MEMBERS"),
    ).toThrowError(RockdevPromotionError);
  });

  it("rejects unavailable media and incomplete or mismatched export evidence", () => {
    for (const mutate of [
      (value: ReturnType<typeof aggregate>) => { value.exports[0]!.usable=false; },
      (value: ReturnType<typeof aggregate>) => { value.exports[0]!.background_pixel_sha256="5".repeat(64); },
      (value: ReturnType<typeof aggregate>) => { value.lines=[]; },
      (value: ReturnType<typeof aggregate>) => { Object.assign(value.lines[0]!,{grade_value:null}); },
    ]) {
      const invalid=aggregate(); mutate(invalid);
      expect(() => derivePlacePromotionMedia(invalid,"MEMBERS")).toThrowError(RockdevPromotionError);
    }
  });
});

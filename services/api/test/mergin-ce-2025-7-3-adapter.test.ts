import { describe, expect, it, vi } from "vitest";
import { MerginPublicationMarkerSchema } from "../src/rockdev/mergin-ce-2025-7-3-adapter.js";
import {
  MERGIN_CE_IMAGE_TARGET_TAG,
  MERGIN_CE_REPORTED_BUILD_HASH,
  MERGIN_CE_REPORTED_VERSION,
  MerginCe2025_7_3Adapter,
  type MerginCeNetworkTransport,
  type RegisteredMerginProject,
} from "../src/rockdev/mergin-ce-2025-7-3-adapter.js";

const project: RegisteredMerginProject = {
  id: "rockdev-field",
  providerNamespace: "topomare-ce",
  upstreamProjectId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d20",
  projectPath: "field/rockdev",
  fieldSchemaVersion: "rockdev-field-v3",
  nextVersion: 4,
};

const change = {
  operation: "UPSERT" as const,
  entityKind: "DEVELOPMENT_PLACE" as const,
  featureId: "018fd3dd-7f55-7c33-b2c7-66c6f7f14d2d",
  payload: { untrusted: "the reconciler validates the extracted feature" },
};

const finalVersion = {
  schemaVersion: 1 as const,
  finalized: true as const,
  provenanceKind: "MERGIN_NATIVE_GPKG_V1" as const,
  providerNamespace: project.providerNamespace,
  upstreamProjectId: project.upstreamProjectId,
  projectPath: project.projectPath,
  projectVersion: 4,
  versionManifestSha256: "a".repeat(64),
  fieldSchemaVersion: project.fieldSchemaVersion,
  merginAuthor: "field-scout",
  sourceGeoPackagePath: "rockdev.gpkg" as const,
  sourceGeoPackageSize: 2048,
  sourceGeoPackageSha1: "b".repeat(40),
  sourceGeoPackageSha256: "c".repeat(64),
  sourceChangeKind: "UPDATED" as const,
  nativeChangesetSha256: "d".repeat(64),
  changes: [change],
};

const compatibility = {
  product: "Mergin Maps Server",
  edition: "CE",
  imageTargetTag: MERGIN_CE_IMAGE_TARGET_TAG,
  reportedVersion: MERGIN_CE_REPORTED_VERSION,
  buildHash: MERGIN_CE_REPORTED_BUILD_HASH,
};

function transport(input?: {
  compatibility?: unknown;
  version?: unknown | null;
  expectedVersion?: number;
}): MerginCeNetworkTransport {
  return {
    async readCompatibilityDocument() {
      return input?.compatibility ?? compatibility;
    },
    async readFinalProjectVersion(request) {
      expect(request).toEqual({
        providerNamespace: project.providerNamespace,
        expectedProjectId: project.upstreamProjectId,
        projectPath: project.projectPath,
        expectedVersion: input?.expectedVersion ?? project.nextVersion,
        fieldSchemaVersion: project.fieldSchemaVersion,
      });
      return input && "version" in input ? input.version : finalVersion;
    },
  };
}

describe("Mergin CE 2025.7.3 adapter", () => {
  it("rejects retired registrations before calling the network transport",async()=>{
    const network={readCompatibilityDocument:vi.fn(),readFinalProjectVersion:vi.fn()};
    for(const fieldSchemaVersion of ["rockdev-field-v1","rockdev-qgis-v1"]) {
      await expect(new MerginCe2025_7_3Adapter(network).readFinalVersion({...project,fieldSchemaVersion}))
        .rejects.toMatchObject({code:"unsupported_field_schema"});
    }
    expect(network.readCompatibilityDocument).not.toHaveBeenCalled();
    expect(network.readFinalProjectVersion).not.toHaveBeenCalled();
  });

  it("preserves historical intake hashes and only adds command marker evidence for the new field-v2 workflow",async()=>{
    const legacy={kind:"OFFLINE_BATCH",ledgerId:project.upstreamProjectId,path:`offline-batches/${project.upstreamProjectId}.json`,size:128,sha1:"a".repeat(40)};
    const before=await new MerginCe2025_7_3Adapter(transport()).readFinalVersion(project);
    const after=await new MerginCe2025_7_3Adapter(transport({version:{...finalVersion,publicationMarkers:[legacy]}})).readFinalVersion(project);
    expect(after?.canonicalPayload).toBe(before?.canonicalPayload);expect(after?.changesetSha256).toBe(before?.changesetSha256);
    const marker={...legacy,kind:"PLACE_COMMAND",path:`place-commands/${legacy.ledgerId}.json`,sha256:"b".repeat(64)};
    const reader=(sha256:string)=>new MerginCe2025_7_3Adapter({async readCompatibilityDocument(){return compatibility;},
      async readFinalProjectVersion(){return {...finalVersion,fieldSchemaVersion:"rockdev-field-v3",publicationMarkers:[{...marker,sha256}]};}})
      .readFinalVersion({...project,fieldSchemaVersion:"rockdev-field-v3"});
    const command=await reader(marker.sha256);
    expect(JSON.parse(command!.canonicalPayload).publicationMarkers).toEqual([marker]);
    expect((await reader("c".repeat(64)))?.changesetSha256).not.toBe(command?.changesetSha256);
    await expect(new MerginCe2025_7_3Adapter(transport({version:{...finalVersion,fieldSchemaVersion:"rockdev-field-v1",publicationMarkers:[marker]}})).readFinalVersion(project))
      .rejects.toMatchObject({code:"field_schema_version_mismatch"});
    expect(MerginPublicationMarkerSchema.safeParse({...marker,sha256:undefined}).success).toBe(false);
    expect(MerginPublicationMarkerSchema.safeParse({...legacy,sha256:marker.sha256}).success).toBe(false);
  });
  it("normalizes exact native GeoPackage provenance and derives a deterministic envelope digest", async () => {
    const first = await new MerginCe2025_7_3Adapter(transport()).readFinalVersion(project);
    const second = await new MerginCe2025_7_3Adapter(transport()).readFinalVersion(project);

    expect(first).toMatchObject({
      provenanceKind: "MERGIN_NATIVE_GPKG_V1",
      projectVersion: 4,
      fieldSchemaVersion: project.fieldSchemaVersion,
      sourceGeoPackagePath: "rockdev.gpkg",
      sourceGeoPackageSize: 2048,
      sourceGeoPackageSha1: "b".repeat(40),
      sourceGeoPackageSha256: "c".repeat(64),
      sourceChangeKind: "UPDATED",
      nativeChangesetSha256: "d".repeat(64),
      merginAuthor: "field-scout",
      changes: [change],
    });
    expect(first?.changesetSha256).toMatch(/^[a-f0-9]{64}$/u);
    expect(second?.changesetSha256).toBe(first?.changesetSha256);
    expect(first?.canonicalPayload).not.toContain("finalized");
  });

  it("normalizes the verified native empty v0 without inventing source fields", async () => {
    const baselineProject = { ...project, nextVersion: 0 };
    const baseline = await new MerginCe2025_7_3Adapter(
      transport({
        expectedVersion: 0,
        version: {
          schemaVersion: 1,
          finalized: true,
          provenanceKind: "MERGIN_NATIVE_EMPTY_V0",
          providerNamespace: project.providerNamespace,
          upstreamProjectId: project.upstreamProjectId,
          projectPath: project.projectPath,
          projectVersion: 0,
          versionManifestSha256: "e".repeat(64),
          merginAuthor: "upstream-project-creator",
          changes: [],
        },
      }),
    ).readFinalVersion(baselineProject);

    expect(baseline).toMatchObject({
      provenanceKind: "MERGIN_NATIVE_EMPTY_V0",
      projectVersion: 0,
      fieldSchemaVersion: project.fieldSchemaVersion,
      merginAuthor: "upstream-project-creator",
      changes: [],
    });
    expect(baseline?.canonicalPayload).not.toContain("fieldSchemaVersion");
    expect(baseline?.canonicalPayload).not.toContain("sourceGeoPackage");
  });

  it.each([
    { ...compatibility, edition: "EE" },
    { ...compatibility, reportedVersion: "2025.7.3" },
    { ...compatibility, buildHash: "0".repeat(40) },
  ])("fails closed for unsupported server identity %#", async (document) => {
    await expect(
      new MerginCe2025_7_3Adapter(
        transport({ compatibility: document }),
      ).readFinalVersion(project),
    ).rejects.toMatchObject({ code: "incompatible_mergin_server" });
  });

  it.each([
    {
      label: "unknown entity kind",
      value: { ...finalVersion, changes: [{ ...change, entityKind: "FUTURE_KIND" }] },
      code: "invalid_final_native_version",
    },
    {
      label: "updated source without GeoDiff hash",
      value: { ...finalVersion, nativeChangesetSha256: null },
      code: "invalid_final_native_version",
    },
    {
      label: "unchanged source with semantic changes",
      value: {
        ...finalVersion,
        sourceChangeKind: "UNCHANGED",
        nativeChangesetSha256: null,
      },
      code: "invalid_final_native_version",
    },
  ])("rejects $label", async ({ value, code }) => {
    await expect(
      new MerginCe2025_7_3Adapter(transport({ version: value })).readFinalVersion(project),
    ).rejects.toMatchObject({ code });
  });

  it.each([
    {
      value: { ...finalVersion, projectVersion: 5 },
      code: "project_version_identity_mismatch",
    },
    {
      value: { ...finalVersion, fieldSchemaVersion: "another-schema" },
      code: "field_schema_version_mismatch",
    },
    {
      value: { ...finalVersion, upstreamProjectId: "118fd3dd-7f55-7c33-b2c7-66c6f7f14d20" },
      code: "project_identity_mismatch",
    },
  ])("binds native provenance to the registered project %#", async ({ value, code }) => {
    await expect(
      new MerginCe2025_7_3Adapter(transport({ version: value })).readFinalVersion(project),
    ).rejects.toMatchObject({ code });
  });

  it("returns null when the next immutable version does not exist", async () => {
    await expect(
      new MerginCe2025_7_3Adapter(transport({ version: null })).readFinalVersion(project),
    ).resolves.toBeNull();
  });
});

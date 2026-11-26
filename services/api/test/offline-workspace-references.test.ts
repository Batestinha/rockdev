import {readFileSync} from 'node:fs';
import {RockdevMapCatalogV3Schema, RockdevOfflineWorkspaceManifestV16Schema} from '@topomare/rockdev-contracts';
import {describe, expect, it} from 'vitest';
import {nationalMapCatalog} from '../../../scripts/tests/national-map-catalog-fixture.js';

const catalogFixture = JSON.parse(readFileSync(new URL('../../../scripts/tests/current-geospatial-fixture.json', import.meta.url), 'utf8'));
const mapCatalog = nationalMapCatalog(RockdevMapCatalogV3Schema.parse(catalogFixture.catalog));
const generatedAt = '2026-11-01T11:00:00Z';
const id = (n: number) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const problem = {problemId: id(3), boulderId: null, containerPlaceId: null, name: 'Undrawn problem',
  description: '', grade: null, revision: 1, updatedAt: generatedAt, archived: false};
const field = {recordKind: 'PROBLEM', recordId: problem.problemId, fieldKey: 'DESCRIPTION', revision: 1};
const workspace = {
  schemaVersion: 16, contract: 'topomare.rockdev.offline.v16', fieldSchemaVersion: 'rockdev-field-v7',
  generatedAt, projectId: null, projectVersion: null, projectedPlaces: [], problems: [], mapCatalog,
  placeHierarchy: {rootPlaceIds: [], places: [], generatedAt, truncated: false},
  limits: {maximumPortablePackBytes: 17_179_869_184, maximumPortablePackEntries: 58, maximumRegionalCacheTiles: 20_000,
    maximumPackZoom: 19, portablePackRetentionDays: 7, routingGraphMaximumBytes: 67_108_864, mobileDataAllowedByDefault: false},
  snapshot: {snapshotId: id(1), accountId: id(2), stateSha256: 'a'.repeat(64)}, fieldProblems: [], drawingBases: [],
  access: {approaches: [], parkings: [], ownerContext: [], sectorPreferences: [], networkReleases: [], currentNetwork: null, snapRadiusMetres: 10},
  trails: {selectedIds: [], records: []}, undrawnProblems: [problem], fieldRevisions: [field],
};
describe('references across national workspace versions', () => {
  it('accepts a native undrawn problem and its metadata revision', () => {
    expect(RockdevOfflineWorkspaceManifestV16Schema.parse(workspace)).toEqual(workspace);
  });
  it.each([
    {fieldRevisions: [{...field, recordKind: 'PLACE'}]},
    {fieldRevisions: [field, field]},
    {fieldRevisions: [{...field, fieldKey: 'DRAWING_PIXELS'}]},
    {undrawnProblems: [{...problem, containerPlaceId: id(4)}]},
    {drawingBases: [{drawingDocumentId: id(7), photoId: id(8), lifecycleRevision: 1, archiveState: 'ACTIVE',
      revisionId: id(9), revisionNumber: null, renderedPngSha256: null, verifiedAt: null}]},
    {access: {...workspace.access, ownerContext: [{approachId: id(4), sectorId: id(5), pathId: id(6),
      geometryRevision: 1, membershipRevision: 1, preferenceRevision: 1}]}},
    {trails: {selectedIds: [id(10)], records: []}},
  ])('rejects broken inherited and native references', change => {
    expect(RockdevOfflineWorkspaceManifestV16Schema.safeParse({...workspace, ...change}).success).toBe(false);
  });
});

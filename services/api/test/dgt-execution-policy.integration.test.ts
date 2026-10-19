import { randomUUID } from "node:crypto";
import { describe, expect, it } from "vitest";
import { RockdevDgtAcquisitionReceiptV3Schema, RockdevDgtPreviewSchema } from "@topomare/rockdev-contracts";
import { RockdevDgtAcquisitionService } from "../src/rockdev/dgt-acquisition-service.js";
import { RockdevDgtReleasePolicyService } from "../src/rockdev/dgt-release-policy-service.js";
import { discoveryDigest as hash } from "../src/rockdev/discovery-support.js";
import { discoveryDatabaseFixture } from "./discovery-database-fixture.js";

import {checkpointAcquisition} from '../src/rockdev/scanning-work-lifecycle.js';

const file = process.env.ROCKDEV_DISCOVERY_TEST_DATABASE_FILE;
describe.skipIf(!file)("DGT acquisition across approved reader releases", () => {
  it("resumes saved files and receipts under an equivalent reviewed image without altering frozen evidence", async () => {
    await discoveryDatabaseFixture(file!, async (owner, pool) => {
      const actor = randomUUID(), account = randomUUID(), worker = randomUUID(), catalog = randomUUID();
      const oldImage = "sha256:" + "a".repeat(64), newImage = "sha256:" + "b".repeat(64);
      const old = new RockdevDgtAcquisitionService(pool, oldImage);
      const current = new RockdevDgtAcquisitionService(pool, newImage);
      const catalogSha256 = hash(catalog), policyId = randomUUID(), previewId = randomUUID();
      const geometry = { type: "Polygon" as const, coordinates: [[[-9,38],[-8.99,38],[-8.99,38.01],[-9,38.01],[-9,38]]] };
      const policy = { schemaVersion: 1 as const, collectionKey: "MDT_50CM" as const, collectionId: "execution-fixture",
        providerCatalogSha256: catalogSha256, allowedAssetKeys: ["data"], allowedOrigins: ["https://fixture.example.test"],
        allowedPathPrefixes: ["/download/"], gdalProfile: "DGT_MDT_50CM_GEOTIFF_V1" as const,
        licenseSha256: hash("fixture license"), attribution: "Synthetic DGT fixture", agentImageDigest: oldImage };
      const original = await old.addCollectionPolicy(actor, { mutationId: randomUUID(), policyId, policy, policySha256: hash(policy) });
      await owner.query(`INSERT INTO rockdev.dgt_catalog_snapshots
        (id,mutation_id,request_sha256,observed_at,catalog_sha256,normalized_catalog,submitted_by_service)
        VALUES($1,$1,$2,clock_timestamp(),$2,'{}','rockdev.dgt.worker')`, [catalog, catalogSha256]);
      await owner.query(`INSERT INTO rockdev.dgt_collection_snapshots
        (id,catalog_snapshot_id,provider_collection_id,title,normalized_sha256,review_status,matched_policy_id,observed_at)
        VALUES($1,$2,$3,'Fixture',$4,'DOWNLOADABLE',$5,clock_timestamp())`,
        [randomUUID(), catalog, policy.collectionId, catalogSha256, policyId]);
      const area = (await owner.query(`INSERT INTO rockdev.dgt_acquisition_preview_requests
        (id,mutation_id,actor_user_id,request_sha256,geometry,collection_keys,requested_at)
        VALUES($1,$1,$2,$3,ST_GeomFromGeoJSON($4),'["MDT_50CM"]',clock_timestamp()-interval '1 second')
        RETURNING ST_Area(geometry::geography) area,ST_Area(ST_Envelope(geometry)::geography) envelope`,
        [previewId, actor, hash(previewId), JSON.stringify(geometry)])).rows[0]!;
      const assets = [0,1].map(n => ({ collectionId: policy.collectionId, itemId: `tile-${n}`, footprint: geometry,
        assetKey: "data", stableMetadataSha256: hash({ n }), estimatedBytes: 100 }));
      const now = Date.now(), preview = RockdevDgtPreviewSchema.parse({ previewId, state: "READY", geometry,
        polygonAreaSquareMetres: area.area, envelopeAreaSquareMetres: area.envelope, collections: ["MDT_50CM"],
        inventory: assets.map((asset, ordinal) => ({ ordinal, ...asset })), inventorySha256: hash(assets), estimatedBytes: 200,
        catalogSha256, policySetSha256: hash([hash(policy)]), attribution: [policy.attribution], licenseSha256: [policy.licenseSha256],
        createdAt: new Date(now).toISOString(), expiresAt: new Date(now + 3600000).toISOString() });
      await old.completePreview(preview);
      const job = (await old.confirm(actor, previewId, { mutationId: randomUUID(), inventorySha256: preview.inventorySha256 })).job;
      const frozen = async () => (await owner.query(`SELECT to_jsonb(j) job,to_jsonb(p) preview,
        (SELECT jsonb_agg(to_jsonb(i) ORDER BY ordinal) FROM rockdev.dgt_acquisition_inventory i WHERE i.preview_id=p.id) inventory,
        (SELECT to_jsonb(policy) FROM rockdev.dgt_collection_policies policy WHERE id=$2) policy
        FROM rockdev.dgt_acquisition_jobs j JOIN rockdev.dgt_acquisition_previews p ON p.id=j.preview_id WHERE j.id=$1`, [job.jobId, policyId])).rows[0];
      const before = await frozen();
      await owner.query("SET LOCAL ROLE rockdev_api");
      const first = (await old.nextAcquisitionJob(worker))!;
      const accountBinding = { bindingEvidenceId: randomUUID(), jobId: job.jobId, claimId: first.claim.claimId,
        accountId: account, credentialVersion: 1, boundAt: new Date().toISOString() };
      await old.recordCredentialBinding({ ...accountBinding, bindingSha256: hash(accountBinding) });
      const checkpoint = async (ordinal: number) => {
        const value = { validationEvidenceId: randomUUID(), jobId: job.jobId, itemOrdinal: ordinal, accountId: account,
          credentialVersion: 1, refreshedMetadataSha256: assets[ordinal]!.stableMetadataSha256,
          validatorKind: "ETAG" as const, validatorSha256: hash("etag"), gdalProfile: policy.gdalProfile,
          gdalEvidenceSha256: hash("gdal"), byteSize: 100, contentSha256: hash({ bytes: ordinal }), validatedAt: new Date().toISOString() };
        await old.recordItemValidation({ ...value, validationSha256: hash(value) });
        const intent = { publicationIntentId: randomUUID(), jobId: job.jobId, itemOrdinal: ordinal,
          validationEvidenceId: value.validationEvidenceId, objectKey: `sha256/${value.contentSha256.slice(0,2)}/${value.contentSha256}`,
          contentSha256: value.contentSha256, byteSize: 100 };
        await old.recordPublicationIntent({ ...intent, intentSha256: hash(intent) });
        return { collectionId: policy.collectionId, itemId: assets[ordinal]!.itemId, assetKey: "data",
          sourceMetadataSha256: assets[ordinal]!.stableMetadataSha256, byteSize: 100, sha256: value.contentSha256,
          objectKey: intent.objectKey, gdalProfile: policy.gdalProfile, validatedAt: value.validatedAt, accountId: account, credentialVersion: 1 };
      };
      const objects = [await checkpoint(0)];
      // Live network claims serialize work, even across an image change.
      expect(await current.nextAcquisitionJob(worker)).toBeUndefined();
      await checkpointAcquisition(pool,{claimId:first.claim.claimId,jobId:job.jobId,workerInstanceId:worker,
        outcome:'YIELDED',reason:'fixture_image_upgrade',itemOrdinal:0});
      await expect(current.nextAcquisitionJob(worker)).rejects.toMatchObject({ code: "policy_drift" });
      await owner.query("RESET ROLE");
      const updated = { ...policy, agentImageDigest: newImage };
      const approval = { schemaVersion: 1 as const, kind: "RELEASE_OPERATOR" as const, releaseId: "fixture-"+randomUUID(),
        sourceCommit: "c".repeat(40), sourceTree: "d".repeat(40), releaseInventorySha256: "e".repeat(64),
        previousPolicySha256: original.policy.policySha256,
        reviewSummary: "Reviewed exact source image and identical provider, path, licence, asset and GDAL constraints.",
        metadataEvidence: (["COLLECTION_METADATA", "LICENSE", "SAMPLE_ITEM"] as const).map(kind => ({ kind,
          sourceUrl: "https://fixture.example.test/metadata", fileName: kind+".json", sha256: kind === "LICENSE" ? policy.licenseSha256 : hash(kind), byteSize: 20, observedAt: new Date().toISOString() })) };
      const release = new RockdevDgtReleasePolicyService(pool);
      await release.approve({ mutationId: randomUUID(), policyId: randomUUID(), policy: updated,
        policySha256: hash(updated), approvalEvidence: approval });
      const unsafe = { ...updated, agentImageDigest: "sha256:"+"f".repeat(64), allowedPathPrefixes: ["/"] };
      await release.approve({ mutationId: randomUUID(), policyId: randomUUID(), policy: unsafe,
        policySha256: hash(unsafe), approvalEvidence: { ...approval, previousPolicySha256: hash(updated) } });
      await owner.query("SET LOCAL ROLE rockdev_api");
      await expect(new RockdevDgtAcquisitionService(pool, unsafe.agentImageDigest).nextAcquisitionJob(worker))
        .rejects.toMatchObject({ code: "policy_drift" });
      await old.recordAgentJobEvent({ schemaVersion: 1, contract: "topomare.rockdev.dgt-cdd-agent.v1",
        eventId: randomUUID(), jobId: job.jobId, event: "QUARANTINED", sanitizedFailureCode: "gdal_rejected",
        evidenceSha256: hash("different quarantine must not be recovered"), occurredAt: new Date().toISOString() });
      expect(await current.networkWorkPending()).toBe(false);
      expect(await current.nextAcquisitionJob(worker)).toBeUndefined();
      await current.mutateJob(actor, job.jobId, "RESUME", { mutationId: randomUUID(), reason: "Continue isolated fixture" });
      await old.recordAgentJobEvent({ schemaVersion: 1, contract: "topomare.rockdev.dgt-cdd-agent.v1",
        eventId: randomUUID(), jobId: job.jobId, event: "QUARANTINED", sanitizedFailureCode: "policy_binding_mismatch",
        evidenceSha256: hash("old worker rejected a stale binding"), occurredAt: new Date().toISOString() });
      expect(await new RockdevDgtAcquisitionService(pool).networkWorkPending(newImage)).toBe(true);
      expect(await new RockdevDgtAcquisitionService(pool).networkWorkPending(unsafe.agentImageDigest)).toBe(false);
      // Recovery appends a queue event; the following scheduler tick claims it.
      expect(await current.nextAcquisitionJob(worker)).toBeUndefined();
      const resumed = (await current.nextAcquisitionJob(worker))!;
      expect(resumed.agentImageDigest).toBe(newImage);
      expect(resumed.policySetSha256).toBe(hash([hash(updated)]));
      expect(resumed.policies[0]!.agentImageDigest).toBe(newImage);
      expect(resumed.claim.claimId).not.toBe(first.claim.claimId);
      expect(resumed.itemValidations).toHaveLength(1);
      expect(resumed.publicationIntents).toHaveLength(1);
      expect((await current.readJob(actor, job.jobId)).state).toBe("QUEUED");
      await checkpointAcquisition(pool,{claimId:resumed.claim.claimId,jobId:job.jobId,workerInstanceId:worker,
        outcome:'YIELDED',reason:'fixture_reader_retry'});
      // A broken future reader must not enter an automatic retry loop.
      await old.recordAgentJobEvent({ schemaVersion: 1, contract: "topomare.rockdev.dgt-cdd-agent.v1",
        eventId: randomUUID(), jobId: job.jobId, event: "QUARANTINED", sanitizedFailureCode: "policy_binding_mismatch",
        evidenceSha256: hash("same image failed again"), occurredAt: new Date().toISOString() });
      expect(await current.networkWorkPending()).toBe(false);
      expect(await current.nextAcquisitionJob(worker)).toBeUndefined();
      await current.mutateJob(actor, job.jobId, "RESUME", { mutationId: randomUUID(), reason: "Continue isolated receipt fixture" });
      const receipt = (overrides = {}) => {
        const unsigned = { schemaVersion: 3 as const, contract: "topomare.rockdev.dgt-cdd-acquisition.v3" as const,
          jobId: job.jobId, previewId, inventorySha256: preview.inventorySha256, catalogSha256,
          policySetSha256: resumed.policySetSha256, agentImageDigest: newImage, objects: [...objects],
          totalBytes: objects.length*100, completedAt: new Date().toISOString(), ...overrides };
        return RockdevDgtAcquisitionReceiptV3Schema.parse({ ...unsigned, receiptSha256: hash(unsigned) });
      };
      await expect(current.publishReceipt(receipt())).rejects.toMatchObject({ code: "agent_submission_mismatch" });
      objects.push(await checkpoint(1));
      await expect(current.publishReceipt(receipt({ objects: objects.map((object, n) => n ? object : { ...object, sha256: hash("changed") }) })))
        .rejects.toMatchObject({ code: "agent_submission_mismatch" });
      await expect(current.publishReceipt(receipt({ agentImageDigest: oldImage, policySetSha256: preview.policySetSha256 })))
        .rejects.toMatchObject({ code: "agent_submission_mismatch" });
      const complete = receipt();
      expect(await current.publishReceipt(complete)).toEqual(complete);
      expect(await new RockdevDgtAcquisitionService(pool, "sha256:"+"0".repeat(64)).publishReceipt(complete)).toEqual(complete);
      await expect(current.publishReceipt(receipt({ totalBytes: 200, completedAt: "2026-01-01T00:00:00Z" })))
        .rejects.toMatchObject({ code: "agent_submission_mismatch" });
      expect((await current.readJob(actor, job.jobId)).state).toBe("COMPLETED");
      expect(await frozen()).toEqual(before);
    });
  }, 60000);
});

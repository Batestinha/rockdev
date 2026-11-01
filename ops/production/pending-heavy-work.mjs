import assert from "node:assert/strict";
import { constants } from "node:fs";
import { open } from "node:fs/promises";
import { pathToFileURL } from "node:url";

// App-owned, read-only admission hints. No claims, commands, subjects, paths or
// credentials cross the host boundary; the normal workers retain final checks.
export async function pendingHeavyWork(database, { dgt, discovery, nationalAcquisition, nationalRawAssets,
  dgtEnabled, discoveryEnabled, dgtAgentImageDigest }) {
  const exists = async (sql, parameters = []) =>
    (await database.query(`SELECT EXISTS (${sql}) AS pending`, parameters)).rows[0].pending;
  if (dgtEnabled && !/^sha256:[a-f0-9]{64}$/u.test(dgtAgentImageDigest ?? "")) {
    throw new Error("DGT pending work requires the deployed agent image digest");
  }
  // A REGISTER cell must first become a discovery job before another large
  // acquisition can advance. Probe that narrow bridge first: besides matching
  // the pipeline order, it prevents unrelated raw-retention and queued-frontier
  // reads from hiding already downloaded input behind their admission deadline.
  const registrationBridge = Boolean(discoveryEnabled && nationalAcquisition &&
    await nationalAcquisition.pending(true));
  // Once the bridge has created and prepared the registration job, keep that
  // same pipeline stage ahead of broad acquisition/retention/frontier probes.
  // Otherwise a cold unrelated query can hide a fully downloaded, runnable
  // REGISTER_SOURCE job until the provider admission deadline expires.
  const runnableRegistration = discoveryEnabled && await exists(`SELECT 1
    FROM rockdev.discovery_jobs j
    JOIN rockdev.national_processing_control p USING(territory)
    WHERE j.kind='REGISTER_SOURCE' AND rockdev.scanning_job_allowed(j)
      AND NOT p.paused AND j.state IN ('QUEUED','RUNNING')
      AND j.retry_after<=clock_timestamp()
      AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())`);
  const acquisition = dgtEnabled && !registrationBridge && !runnableRegistration && (
    Boolean(discoveryEnabled && nationalAcquisition && await nationalAcquisition.pending()) ||
    Boolean(nationalRawAssets && await nationalRawAssets.pending()) ||
    Boolean(await dgt.nextCredentialValidation())
    || Boolean(await dgt.nextPreviewRequest())
    || await dgt.networkWorkPending(dgtAgentImageDigest)
    || Boolean(await dgt.nextRetentionWork())
  );
  const sourceRefresh = dgtEnabled && !acquisition && await exists(`
    WITH latest AS (
      SELECT submitted_at, normalized_catalog
      FROM rockdev.dgt_catalog_snapshots
      ORDER BY submitted_at DESC, observed_at DESC, id DESC
      LIMIT 1
    )
    SELECT 1 WHERE NOT EXISTS (
      SELECT 1 FROM latest
      WHERE submitted_at > clock_timestamp() - interval '1 day'
        AND normalized_catalog->>'agentImageDigest' = $1
        AND NOT EXISTS (
          SELECT 1 FROM rockdev.dgt_collection_policies
          WHERE approved_at > latest.submitted_at
        )
    )`, [dgtAgentImageDigest]);
  const detector = discoveryEnabled && (registrationBridge || runnableRegistration ||
    Boolean(discovery && await discovery.pending()));
  const scanningPaused = discoveryEnabled && await exists(`SELECT 1 WHERE EXISTS (
      SELECT 1 FROM rockdev.national_processing_control WHERE territory='MAINLAND' AND paused
    ) OR EXISTS (
      SELECT 1 FROM rockdev.scanning_control WHERE paused
    )`);
  const terrainScanPending = discoveryEnabled && await exists(`SELECT 1 FROM rockdev.discovery_jobs j
    JOIN rockdev.national_processing_control p USING(territory)
    WHERE (j.kind='SCAN' OR (j.kind='EVALUATE' AND j.payload->>'contract'='rockdev.scanner-shadow-evaluation.v1')) AND rockdev.scanning_job_allowed(j)
      AND ((j.state='RUNNING' AND j.lease_until>clock_timestamp()) OR
        ((NOT p.paused OR j.kind='EVALUATE') AND (j.kind='EVALUATE' OR j.territory<>'MAINLAND' OR rockdev.discovery_automatic_scanning() OR rockdev.discovery_manual_job(j))
          AND j.state IN ('QUEUED','RUNNING') AND j.retry_after<=clock_timestamp()
          AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())))`);
  const detectorClass = async (manual) => discoveryEnabled && await exists(`SELECT 1
    FROM rockdev.discovery_jobs j JOIN rockdev.national_processing_control p USING(territory)
    WHERE (rockdev.scanning_job_allowed(j) OR (j.kind='REGISTER_SOURCE' AND j.state='QUEUED'
        AND rockdev.scanning_job_selected(j) AND NOT EXISTS (
          SELECT 1 FROM rockdev.discovery_registration_input_preparations prepared WHERE prepared.job_id=j.id)))
      AND (NOT p.paused OR j.kind IN ('PUBLISH_MAP_LAYERS','REFRESH_PRIORITIES','TRAIN','EVALUATE'))
      AND (j.kind NOT IN ('TRAIN','EVALUATE') OR NOT EXISTS(SELECT 1 FROM rockdev.discovery_learning_control l WHERE l.modality=coalesce(j.payload#>>'{snapshot,modality}',CASE WHEN j.payload->>'contract'='rockdev.scanner-shadow-evaluation.v1' THEN 'LIDAR' END) AND l.paused))
      AND j.state IN ('QUEUED','RUNNING') AND j.retry_after<=clock_timestamp()
      AND (j.lease_until IS NULL OR j.lease_until<clock_timestamp())
      AND rockdev.discovery_manual_job(j) IS ${manual ? "TRUE" : "FALSE"}`);
  const foregroundDetector = detector && await detectorClass(true);
  const backgroundDetector = detector && (await detectorClass(false) || !foregroundDetector);
  const exportWork = await exists(`SELECT 1 FROM rockdev.drawing_export_jobs job
    JOIN rockdev.drawing_documents document ON document.id = job.drawing_document_id
    WHERE (
      (job.state IN ('QUEUED','RUNNING') AND job.adapter_cut_session_ulid IS NULL
        AND document.export_freeze_state = 'FREEZING' AND document.export_lease_job_id = job.id)
      OR (job.state = 'VERIFYING' AND document.export_freeze_state = 'FROZEN'
        AND job.adapter_cut_contract_version = 1 AND document.export_lease_job_id = job.id
        AND NOT EXISTS (SELECT 1 FROM rockdev.drawing_export_bundles bundle WHERE bundle.export_job_id = job.id))
      OR (job.state = 'SUCCEEDED'
        AND EXISTS (SELECT 1 FROM rockdev.drawing_export_bundles bundle
          JOIN rockdev.drawing_export_artifacts artifact ON artifact.bundle_id = bundle.id
          WHERE bundle.export_job_id = job.id AND artifact.kind = 'PNG')
        AND NOT EXISTS (SELECT 1 FROM rockdev.drawpile_export_events event
          WHERE event.export_job_id = job.id AND event.event_type = 'PUBLICATION_RECEIPTED'))
    )`);
  const mapPack = await exists(`SELECT 1 FROM rockdev.national_map_pack_work w
    JOIN rockdev.national_map_pack_requests r ON r.id=w.pack_id
    LEFT JOIN rockdev.national_map_pack_publications p ON p.pack_id=w.pack_id
    WHERE (r.plan->>'schemaVersion' IN ('5','6','7','8','9','10','11','12','13') AND w.state IN ('QUEUED','BUILDING') AND w.retry_after<=clock_timestamp())
      OR (r.plan->>'schemaVersion' IN ('5','6','7','8','9','10','11','12','13') AND w.state='READY' AND p.expires_at>clock_timestamp() AND NOT EXISTS (
        SELECT 1 FROM rockdev.national_map_pack_events e WHERE e.pack_id=w.pack_id AND e.event='DELIVERY_READY'))
      OR (w.state IN ('READY','FAILED','EXPIRED') AND p.expires_at<=clock_timestamp() AND NOT EXISTS (
        SELECT 1 FROM rockdev.national_map_pack_events e WHERE e.pack_id=w.pack_id AND e.event='EXPIRED'))
      OR (r.plan->>'schemaVersion' NOT IN ('5','6','7','8','9','10','11','12','13') AND w.state IN ('FAILED','EXPIRED') AND NOT EXISTS (
        SELECT 1 FROM rockdev.national_map_pack_events e WHERE e.pack_id=w.pack_id AND e.detail->>'retirementStageComplete'='true'))`)
    || await exists(`SELECT 1 FROM rockdev.map_pack_requests_v2 r
      JOIN LATERAL (SELECT state FROM rockdev.map_pack_status_events_v2 WHERE pack_id=r.id ORDER BY id DESC LIMIT 1) latest ON true
      WHERE (latest.state IN ('READY','EXPIRED') AND EXISTS (
        SELECT 1 FROM rockdev.map_pack_status_events_v2 ready WHERE ready.pack_id=r.id AND ready.state='READY' AND ready.expires_at<=clock_timestamp()))
        OR (latest.state='FAILED' AND NOT EXISTS (
          SELECT 1 FROM rockdev.map_pack_retention_evidence_v2 e WHERE e.pack_id=r.id AND e.object_kind='STAGING' AND e.phase='ACKNOWLEDGED'))`)
    || await exists(`SELECT 1 FROM rockdev.map_pack_requests r
      JOIN LATERAL (SELECT state FROM rockdev.map_pack_status_events WHERE pack_id=r.id ORDER BY id DESC LIMIT 1) latest ON true
      WHERE (latest.state IN ('READY','EXPIRED') AND EXISTS (
        SELECT 1 FROM rockdev.map_pack_status_events ready WHERE ready.pack_id=r.id AND ready.state='READY' AND ready.expires_at<=clock_timestamp()))
        OR (latest.state='FAILED' AND NOT EXISTS (
          SELECT 1 FROM rockdev.map_pack_retention_evidence e WHERE e.pack_id=r.id AND e.object_kind='STAGING' AND e.phase IN ('COMPLETED','FAILED')))`);
  // Claim rows are intentionally unreadable by the API. The owning worker's
  // security-definer functions enforce leases; public app events let this hint
  // exclude completed publication without granting access to private claims.
  const workClass = (queued) => ({ queued: queued ? 1 : 0, active: 0, oldestQueuedAt: null });
  const job = (foreground, background) => ({ foreground: workClass(foreground),
    background: workClass(background), lastCompletedAt: null });
  return {
    "rockdev-acquisition": job(false, acquisition),
    "rockdev-source-refresh": job(false, sourceRefresh),
    "rockdev-detector": { ...job(foregroundDetector, backgroundDetector),
      activityKey: terrainScanPending ? "terrain-analysis" : "discovery-maintenance",
      scanningPaused },
    "rockdev-export": job(exportWork, false),
    "rockdev-map-pack": job(mapPack, false),
  };
}

async function main() {
  assert.equal(process.argv.length, 2, "pending-work probe takes no arguments");
  assert.equal(process.env.NODE_ENV, "production");
  const handle = await open(process.env.ROCKDEV_DATABASE_URL_FILE, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  let databaseUrl;
  try {
    const before = await handle.stat();
    assert.ok(before.isFile() && before.nlink === 1 && before.uid === process.getuid()
      && (before.mode & 0o077) === 0 && before.size > 0 && before.size <= 65536);
    databaseUrl = (await handle.readFile("utf8")).trim();
    const after = await handle.stat();
    assert.ok(before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs);
  } finally { await handle.close(); }
  const { default: pg } = await import("pg");
  const { RockdevDgtAcquisitionService } = await import("../../services/api/dist/rockdev/dgt-acquisition-service.js");
  const { DiscoveryService } = await import("../../services/api/dist/rockdev/discovery-service.js");
  const { NationalRawAssetsService } = await import("../../services/api/dist/rockdev/national-raw-assets-service.js");
  const { NationalAcquisitionService } = await import("../../services/api/dist/rockdev/national-acquisition-service.js");
  // Some read services borrow a client for their own read-only transaction.
  // Give them a real pool; passing an already connected Client makes connect()
  // fail and suppresses every job hint, including a pending saved area.
  const database = new pg.Pool({ connectionString: databaseUrl, application_name: "rockdev-pending-heavy-work",
    max: 1, options: "-c default_transaction_read_only=on",
    // Bound admission reads, but allow cold storage enough time for the
    // linear current-identity comparison (the previous 1.5 s was too tight).
    connectionTimeoutMillis: 3000, statement_timeout: 3000, query_timeout: 3500 });
  try {
    const discoveryEnabled = process.env.ROCKDEV_DISCOVERY_ENABLED === "true";
    const jobs = await pendingHeavyWork(database, {
      dgt: new RockdevDgtAcquisitionService(database, process.env.ROCKDEV_DGT_AGENT_IMAGE_DIGEST),
      discovery: new DiscoveryService(database),
      nationalAcquisition: new NationalAcquisitionService(database),
      nationalRawAssets: new NationalRawAssetsService(database),
      dgtEnabled: process.env.ROCKDEV_DGT_ACQUISITION_ENABLED === "true", discoveryEnabled,
      dgtAgentImageDigest: process.env.ROCKDEV_DGT_AGENT_IMAGE_DIGEST,
    });
    console.log(JSON.stringify({ schemaVersion: "topomare.pending-work.v4", app: "rockdev", jobs }));
  } finally {
    await database.end();
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch(() => { console.error("RockDev pending-work probe failed"); process.exitCode = 1; });
}

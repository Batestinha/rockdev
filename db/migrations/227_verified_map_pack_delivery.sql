-- Reverify retained publications through the normal worker before granting
-- the read-only web tier access. Immutable plans, receipts and bytes remain intact.
UPDATE rockdev.national_map_pack_work AS work
SET state = 'BUILDING', retry_after = clock_timestamp(), failure_code = NULL
FROM rockdev.national_map_pack_publications AS publication,
     rockdev.national_map_pack_requests AS request
WHERE publication.pack_id = work.pack_id
  AND request.id = work.pack_id
  AND request.plan->>'schemaVersion' IN ('5', '6', '7')
  AND work.state = 'READY'
  AND publication.expires_at > clock_timestamp();

ALTER TABLE rockdev.source_topo_restyles ADD COLUMN source_geometry_correction boolean NOT NULL DEFAULT false;
ALTER TABLE rockdev.source_topo_inbox_lines DROP CONSTRAINT source_topo_inbox_lines_outcome_check;
ALTER TABLE rockdev.source_topo_inbox_lines ADD CHECK (outcome IN ('IMPORTED','ALREADY_DRAWN','SUPERSEDED'));
CREATE INDEX source_topo_canonical_photo_inbox ON rockdev.source_topo_inbox
  (image_sha256,(lines#>>'{0,mediaOwnerId}'),sequence) WHERE sequence<0;

-- A photo can return to an earlier geometry. Remember the current input
-- separately from its immutable receipts, including receipts for earlier visits.
CREATE TABLE rockdev.canonical_topo_heads(
  asset_sha256 text NOT NULL,
  place_context text NOT NULL,
  payload_key text NOT NULL,
  sequence bigint NOT NULL REFERENCES rockdev.canonical_topo_receipts(sequence),
  PRIMARY KEY(asset_sha256,place_context)
);
WITH received AS (
  SELECT r.asset_sha256,r.sequence,r.key,coalesce(c.record#>>'{climb,regionId}',c.record#>>'{climb,areaId}',
    c.record#>>'{climb,sectorId}',c.record#>>'{climb,rockId}') place_context
  FROM rockdev.canonical_topo_receipts r JOIN rockdev.climbing_cache c ON c.id=r.climb_id
  WHERE r.key LIKE 'canonical-photo-v3:%'
), latest AS (
  SELECT DISTINCT ON(asset_sha256,place_context) * FROM received WHERE place_context IS NOT NULL
  ORDER BY asset_sha256,place_context,sequence
)
INSERT INTO rockdev.canonical_topo_heads(asset_sha256,place_context,payload_key,sequence)
SELECT v.asset_sha256,v.place_context,v.key,v.sequence FROM latest v
JOIN rockdev.source_topo_inbox i ON i.sequence=v.sequence
WHERE NOT EXISTS (
  -- Only an actually different, previously acknowledged source recording needs
  -- a fresh delivery. No photo bytes are read or copied during the migration.
  SELECT 1 FROM jsonb_array_elements(i.lines) desired
  JOIN rockdev.topo_lines l ON l.canonical_problem_id=desired->>'canonicalClimbId'
  JOIN rockdev.drawing_documents d ON d.id=l.drawing_document_id
  JOIN rockdev.protected_photos p ON p.id=d.photo_id
  JOIN rockdev.photo_submissions s ON s.id=p.submission_id
  JOIN rockdev.media_blobs b ON b.id=p.blob_id
  JOIN LATERAL (
    SELECT m.markup FROM rockdev.source_topo_import_lines m WHERE m.operation_id=l.mutation_id
    UNION ALL SELECT m.markup FROM rockdev.source_topo_restyle_lines m WHERE m.operation_id=l.mutation_id
  ) current ON true
  WHERE b.sha256=i.image_sha256 AND s.boulder_id::text=desired->>'mediaOwnerId'
    AND p.publication_state='ACTIVE' AND s.archived_at IS NULL AND d.archived_at IS NULL
    AND l.state='ACTIVE' AND l.archived_at IS NULL
    AND (SELECT jsonb_agg(stroke->'points' ORDER BY ord) FROM jsonb_array_elements(current.markup->'strokes')
      WITH ORDINALITY item(stroke,ord)) IS DISTINCT FROM coalesce(desired->'strokes',jsonb_build_array(desired->'points'))
);
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE ON rockdev.canonical_topo_heads TO rockdev_api;
  END IF;
END $$;

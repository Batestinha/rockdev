-- Crops a newer source photo retired on 2026-11-09 had only their topo archived; the photo
-- stayed listed with no drawing, so its preview failed. Archive the photo as a replaced one is.
UPDATE rockdev.photo_submissions submission
SET archived_at=document.archived_at,archived_by=document.archived_by,
  archive_reason='Replaced by a newer photo from the same source'
FROM rockdev.protected_photos photo
JOIN rockdev.drawing_documents document ON document.photo_id=photo.id
WHERE submission.id=photo.submission_id AND submission.archived_at IS NULL
  AND document.state='ARCHIVED' AND document.archive_reason='Replaced by a newer photo from the same source'
  AND document.archived_by='5f1c6a10-2b7e-4c3a-9d41-7a0e3c5b1f01';

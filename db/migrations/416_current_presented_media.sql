-- A previous owner's immutable presentation can retain a photo that later
-- moved and was archived. History remains intact; current provider snapshots
-- must honour the photo's current lifecycle even through that old reference.
CREATE OR REPLACE VIEW rockdev.climbing_presented_photos AS
 SELECT DISTINCT shown.photo_id FROM (
  SELECT unnest(snapshot.photo_ids) photo_id FROM rockdev.climbing_render_states state
   JOIN rockdev.climbing_render_presentations snapshot ON snapshot.id=state.presentation_id
  UNION SELECT p.id FROM rockdev.protected_photos p JOIN rockdev.photo_submissions s ON s.id=p.submission_id
   JOIN rockdev.climbing_media_bindings binding ON binding.id=s.boulder_id
   WHERE p.publication_state='ACTIVE' AND s.archived_at IS NULL AND NOT EXISTS(
    SELECT 1 FROM rockdev.climbing_render_states native WHERE native.place_id=binding.canonical_id AND native.presentation_id IS NOT NULL)
 ) shown JOIN rockdev.protected_photos photo ON photo.id=shown.photo_id
 JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
 WHERE photo.publication_state='ACTIVE' AND photo.deleted_at IS NULL AND submission.archived_at IS NULL;

-- Notify only owners whose replica still lists a retired native photo. The
-- provider signs the corrected snapshot; no canonical record is edited here.
SELECT rockdev.climbing_media_changed(affected.place_id) FROM (
 SELECT DISTINCT submission.boulder_id place_id
 FROM rockdev.protected_photos photo JOIN rockdev.photo_submissions submission ON submission.id=photo.submission_id
 JOIN rockdev.climbing_cache owner ON owner.id=submission.boulder_id::text OR submission.boulder_id::text=ANY(owner.aliases)
 WHERE (photo.publication_state<>'ACTIVE' OR photo.deleted_at IS NOT NULL OR submission.archived_at IS NOT NULL)
   AND owner.available AND owner.record->>'stage'<>'ARCHIVED'
   AND owner.record->'media' @> jsonb_build_array(jsonb_build_object('id',photo.id::text,'provider','ROCKDEV'))
) affected;

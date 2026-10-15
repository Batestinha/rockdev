-- Bulk-loaded display geometry is not visible to autovacuum until commit.
-- Give the builder a fixed-table statistics operation without granting broad
-- maintenance privileges or access to the underlying staging relation.
CREATE FUNCTION rockdev.analyze_overlay_display(p_input boolean)
RETURNS void LANGUAGE plpgsql SECURITY DEFINER SET search_path=pg_catalog AS $$
BEGIN
  IF nullif(current_setting('rockdev.display_build',true),'') IS NULL THEN
    RAISE EXCEPTION 'An active display build is required';
  END IF;
  IF p_input THEN
    ANALYZE (BUFFER_USAGE_LIMIT '8MB') rockdev.overlay_display_staging(release_id,geometry);
  ELSE
    ANALYZE (BUFFER_USAGE_LIMIT '8MB') rockdev.overlay_display_parts(release_id,zoom_band,geometry);
  END IF;
END $$;
REVOKE ALL ON FUNCTION rockdev.analyze_overlay_display(boolean) FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT EXECUTE ON FUNCTION rockdev.analyze_overlay_display(boolean) TO rockdev_api;
  END IF;
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_operator') THEN
    GRANT EXECUTE ON FUNCTION rockdev.analyze_overlay_display(boolean) TO rockdev_operator;
  END IF;
END $$;

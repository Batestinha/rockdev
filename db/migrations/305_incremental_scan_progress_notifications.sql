-- Reusing immutable work does not transition the original job again. Notify
-- the ordinary bounded reconciler when a new source binding reuses that work.
CREATE FUNCTION rockdev.incremental_scan_progress_dirty() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
BEGIN
 INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y) VALUES(NEW.cell_x,NEW.cell_y)
 ON CONFLICT(cell_x,cell_y) DO UPDATE SET changed_at=clock_timestamp();
 RETURN NEW;
END $$;
CREATE TRIGGER incremental_scan_source_progress AFTER INSERT ON rockdev.discovery_incremental_sources
 FOR EACH ROW EXECUTE FUNCTION rockdev.incremental_scan_progress_dirty();
CREATE TRIGGER incremental_scan_alias_progress AFTER INSERT ON rockdev.discovery_scan_source_aliases
 FOR EACH ROW EXECUTE FUNCTION rockdev.incremental_scan_progress_dirty();

-- Resolution semantics changed without a new job event. Refresh outstanding
-- projections while preserving frozen requests and completed scan evidence.
INSERT INTO rockdev.scanning_dirty_cells(cell_x,cell_y)
 SELECT DISTINCT p.cell_x,p.cell_y FROM rockdev.scanning_cell_progress p
 JOIN rockdev.scanning_control c ON c.execution_id=p.execution_id
 WHERE p.state IN('PENDING','BLOCKED')
 UNION
 SELECT DISTINCT m.cell_x,m.cell_y FROM rockdev.scanning_manual_cells m
 JOIN rockdev.scanning_selection_batches b ON b.batch_id=m.request_id AND b.active
 JOIN rockdev.scanning_selections s ON s.id=b.selection_id
 WHERE m.state IN('PENDING','BLOCKED') AND s.state IN('QUEUED','PAUSED')
 ON CONFLICT(cell_x,cell_y) DO UPDATE SET changed_at=clock_timestamp();
REVOKE ALL ON FUNCTION rockdev.incremental_scan_progress_dirty() FROM PUBLIC;
DO $$ BEGIN IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
 GRANT EXECUTE ON FUNCTION rockdev.incremental_scan_progress_dirty() TO rockdev_api;
END IF;END $$;

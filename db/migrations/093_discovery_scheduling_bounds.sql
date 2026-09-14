ALTER TABLE rockdev.discovery_learning_control ADD COLUMN scheduler_retry_after timestamptz NOT NULL DEFAULT 'epoch';
CREATE INDEX discovery_human_find_current ON rockdev.boulders(id,geometry_revision)
  WHERE place_epoch=2 AND location IS NOT NULL AND tombstoned_at IS NULL;

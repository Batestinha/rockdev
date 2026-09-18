CREATE UNIQUE INDEX place_manual_grouping_mutation ON rockdev.place_grouping_events(actor_user_id,mutation_id) WHERE kind='MANUAL';
CREATE INDEX boulder_physical_neighbours ON rockdev.boulders USING gist((location::geography))
 WHERE place_epoch=2 AND tombstoned_at IS NULL AND archived_at IS NULL AND location IS NOT NULL;
-- A group merge preserves history under a specific retirement reason.
DO $$ DECLARE c record; BEGIN
 FOR c IN SELECT conname,pg_get_constraintdef(oid) definition FROM pg_constraint
 WHERE conrelid='rockdev.development_place_containers'::regclass AND contype='c' AND pg_get_constraintdef(oid) LIKE '%automatic_sector_retired%'
 LOOP
  EXECUTE format('ALTER TABLE rockdev.development_place_containers DROP CONSTRAINT %I',c.conname);
  EXECUTE format('ALTER TABLE rockdev.development_place_containers ADD CONSTRAINT %I %s',c.conname,
   replace(c.definition,'''automatic_sector_retired''::text','''automatic_sector_retired''::text, ''group_merged''::text'));
 END LOOP;
END $$;

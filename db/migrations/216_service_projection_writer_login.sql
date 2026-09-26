-- Platform grants a project-scoped Mergin writer lease. The native author is
-- bound to the retained ledger and verified native receipt by the cursor
-- trigger; it need not be one hard-coded login across every environment.
DO $migration$ DECLARE prior_check text;
  old_clause constant text := '(mergin_author = ''rockdev-projection-service''::text)';
  new_clause constant text := '(char_length(mergin_author) BETWEEN 1 AND 255)';
BEGIN
  SELECT pg_get_expr(conbin,conrelid) INTO prior_check FROM pg_constraint
  WHERE conrelid='rockdev.intake_batches'::regclass
    AND conname='rockdev_intake_batch_provenance_kind_check';
  IF prior_check IS NULL OR position(old_clause in prior_check)=0 THEN
    RAISE EXCEPTION 'reviewed service writer provenance clause is missing';
  END IF;
  ALTER TABLE rockdev.intake_batches DROP CONSTRAINT rockdev_intake_batch_provenance_kind_check;
  EXECUTE format('ALTER TABLE rockdev.intake_batches ADD CONSTRAINT rockdev_intake_batch_provenance_kind_check CHECK (%s)',
    replace(prior_check,old_clause,new_clause));
END $migration$;

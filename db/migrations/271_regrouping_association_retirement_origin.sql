-- A regrouping transfer is not a user's removal. Historical retired links
-- remain unclassified and are never repaired or revived by this migration.
ALTER TABLE rockdev.shared_approach_owners ADD COLUMN retirement_kind text
  CHECK(retirement_kind IN ('USER','REGROUPING')),
  ADD CONSTRAINT shared_approach_retirement_kind_requires_retirement
    CHECK(retirement_kind IS NULL OR retired_at IS NOT NULL);

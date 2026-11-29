-- Each accepted photograph can be checked for a native brush change using
-- immutable recording receipts, without fetching the photographs again.
ALTER TABLE rockdev.canonical_topo_heads ADD COLUMN recording_version smallint NOT NULL DEFAULT 1
  CHECK(recording_version >= 1);
CREATE INDEX canonical_topo_heads_previous_brush ON rockdev.canonical_topo_heads(sequence)
  WHERE recording_version < 2;

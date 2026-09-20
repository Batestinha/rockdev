-- Cell masks must not read ordinary building rows before rejecting their kind.
-- Keep the existing footprint geometry, verification rule and frozen inputs.
CREATE INDEX discovery_verified_settlement_location
 ON rockdev.discovery_exclusion_features USING gist(geometry)
 WHERE kind='SETTLEMENT' AND properties->>'verifiedFootprint'='true';
CREATE INDEX discovery_verified_settlement_snapshot
 ON rockdev.discovery_exclusion_features(snapshot_id,feature_id)
 WHERE kind='SETTLEMENT' AND properties->>'verifiedFootprint'='true';

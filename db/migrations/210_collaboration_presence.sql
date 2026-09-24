-- A stream connection marks an operator as present even while no field is
-- focused. Stale connections expire after a crashed browser or API instance.
ALTER TABLE rockdev.collaboration_events
  DROP CONSTRAINT collaboration_events_event_kind_check,
  ADD CONSTRAINT collaboration_events_event_kind_check
    CHECK(event_kind IN ('FOCUS','BLUR','COMMIT','TOPO_STATUS','STRUCTURAL','PRESENCE'));

CREATE TABLE rockdev.collaboration_presence (
  connection_id uuid PRIMARY KEY,
  place_id uuid NOT NULL,
  actor_user_id uuid NOT NULL,
  entered_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  expires_at timestamptz NOT NULL DEFAULT clock_timestamp()+interval '65 seconds',
  CHECK(expires_at>entered_at)
);
CREATE INDEX collaboration_presence_place_idx
  ON rockdev.collaboration_presence(place_id,expires_at);
DO $grants$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT,UPDATE,DELETE ON rockdev.collaboration_presence TO rockdev_api;
  END IF;
END $grants$;

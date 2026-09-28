-- Publication delivery is separate from the retained terminal build state.
-- The worker appends this receipt only after verifying the published bytes.
ALTER TABLE rockdev.national_map_pack_events
  DROP CONSTRAINT national_map_pack_events_event_check;
ALTER TABLE rockdev.national_map_pack_events
  ADD CONSTRAINT national_map_pack_events_event_check CHECK (event IN (
    'QUEUED','BUILDING','FILE_READY','READY','RETRY','FAILED','EXPIRED',
    'FILE_REMOVAL_AUTHORIZED','FILE_REMOVED','DELIVERY_READY'
  ));
CREATE UNIQUE INDEX national_map_pack_delivery_receipt
  ON rockdev.national_map_pack_events(pack_id) WHERE event='DELIVERY_READY';

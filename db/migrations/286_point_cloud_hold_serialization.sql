-- Hold admission and deletion authorization serialize on the physical object.
-- A hold must never promise to preserve bytes already authorized for removal.
CREATE FUNCTION rockdev.guard_national_raw_hold() RETURNS trigger
LANGUAGE plpgsql SET search_path=pg_catalog AS $$
DECLARE raw rockdev.national_raw_cache;
BEGIN
  IF TG_OP='UPDATE' THEN
    IF (NEW.id,NEW.sha256,NEW.owner,NEW.reason,NEW.created_at) IS DISTINCT FROM
       (OLD.id,OLD.sha256,OLD.owner,OLD.reason,OLD.created_at)
       OR (OLD.released_at IS NOT NULL AND NEW IS DISTINCT FROM OLD) THEN
      RAISE EXCEPTION 'RAW_HOLD_IMMUTABLE: retain the original hold identity and release';
    END IF;
  END IF;
  IF NEW.released_at IS NULL AND (NEW.expires_at IS NULL OR NEW.expires_at>clock_timestamp()) THEN
    SELECT * INTO raw FROM rockdev.national_raw_cache WHERE sha256=NEW.sha256 FOR UPDATE;
    IF raw.sha256 IS NULL OR NOT raw.present OR raw.eviction_id IS NOT NULL THEN
      RAISE EXCEPTION 'RAW_HOLD_INPUT_UNAVAILABLE: reacquire the exact source bytes before admitting a hold';
    END IF;
  END IF;
  RETURN NEW;
END $$;
REVOKE ALL ON FUNCTION rockdev.guard_national_raw_hold() FROM PUBLIC;
ALTER FUNCTION rockdev.guard_national_raw_hold() SECURITY DEFINER;
CREATE TRIGGER national_raw_hold_guard BEFORE INSERT OR UPDATE ON rockdev.national_raw_holds
  FOR EACH ROW EXECUTE FUNCTION rockdev.guard_national_raw_hold();

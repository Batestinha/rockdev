-- A stale owner replica is an unavailable dependency, not a retired drawing.
-- Preserve the existing availability checks once a fresh snapshot is present.
DO $migration$
DECLARE definition text; original text;
BEGIN
 SELECT pg_get_functiondef('rockdev.lock_current_media_boulder(uuid)'::regprocedure) INTO original;
 definition:=replace(original,
  'IF EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN',
  'IF EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND configured) THEN
   IF NOT EXISTS(SELECT 1 FROM rockdev.climbing_cache_state WHERE singleton AND ready
     AND refreshed_at>clock_timestamp()-interval ''60 seconds'') THEN
    RAISE EXCEPTION USING ERRCODE=''55000'',MESSAGE=''Climbing replica is not ready for native work'';
   END IF;');
 IF definition=original THEN RAISE EXCEPTION 'Owner replica availability guard not found'; END IF;
 EXECUTE definition;

 -- Migrated places can have a retained legacy row and still have suffered the
 -- same owner dependency failure. Its presence says nothing about availability.
 -- The recovery keeps all original attempts and still requires a fresh, active
 -- canonical owner, available photo/blob, eligible drawing, and source recording.
 SELECT pg_get_functiondef('rockdev.recover_native_owner_command(uuid,text)'::regprocedure) INTO original;
 definition:=replace(original,' OR EXISTS(SELECT 1 FROM rockdev.boulders WHERE id=physical)','');
 IF definition=original THEN RAISE EXCEPTION 'Native dependency recovery guard not found'; END IF;
 definition:=replace(definition,'Recovered owner-only media dependency required','Recovered canonical media dependency required');
 EXECUTE definition;
END $migration$;

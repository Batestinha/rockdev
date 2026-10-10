-- The old mixed-provider ledger remains immutable evidence. Never guess which
-- provider its historical rows belong to. New admissions fail closed until a
-- manual provider baseline explicitly reconciles that historical usage.
CREATE TABLE rockdev.map_3d_baselines (
  request_id uuid PRIMARY KEY, provider text NOT NULL CHECK(provider IN ('cesium-ion','google-maps')),
  actor_id uuid NOT NULL, fingerprint text NOT NULL CHECK(length(fingerprint)=64),
  scope text NOT NULL, period_start timestamptz NOT NULL, period_end timestamptz NOT NULL,
  time_zone text NOT NULL, monthly_limit integer NOT NULL CHECK(monthly_limit>=0),
  reported_usage integer NOT NULL CHECK(reported_usage>=0), report_cutoff timestamptz NOT NULL,
  unreported_external_usage integer NOT NULL CHECK(unreported_external_usage>=0),
  provenance text NOT NULL, verified_at timestamptz NOT NULL DEFAULT clock_timestamp(),
  CHECK(monthly_limit<=CASE provider WHEN 'cesium-ion' THEN 1000 ELSE 5000 END),
  CHECK(period_end>period_start), CHECK(report_cutoff>=period_start AND report_cutoff<period_end)
);
CREATE TABLE rockdev.map_3d_budget_state (
  provider text PRIMARY KEY CHECK(provider IN ('cesium-ion','google-maps')),
  baseline_id uuid NOT NULL REFERENCES rockdev.map_3d_baselines(request_id),
  monthly_used integer NOT NULL CHECK(monthly_used>=0),
  bank integer NOT NULL CHECK(bank>=0), last_release_day text,
  today_release integer NOT NULL CHECK(today_release>=0), carried_balance integer NOT NULL CHECK(carried_balance>=0)
);
CREATE TABLE rockdev.map_3d_development_sessions (
  request_id uuid PRIMARY KEY, actor_id uuid NOT NULL, subject_id uuid NOT NULL, session_id uuid NOT NULL,
  fingerprint text NOT NULL CHECK(length(fingerprint)=64),
  credential_kind text NOT NULL CHECK(credential_kind IN ('BROWSER_SESSION','MACHINE_DELEGATION','BEARER')),
  purpose text NOT NULL, maximum_starts integer NOT NULL CHECK(maximum_starts>0),
  created_at timestamptz NOT NULL DEFAULT clock_timestamp(), expires_at timestamptz NOT NULL,
  revoked_at timestamptz, CHECK(expires_at>created_at)
);
CREATE TABLE rockdev.map_3d_admissions (
  request_id uuid PRIMARY KEY, provider text NOT NULL CHECK(provider IN ('cesium-ion','google-maps')),
  actor_id uuid NOT NULL, session_id uuid NOT NULL, fingerprint text NOT NULL CHECK(length(fingerprint)=64),
  baseline_id uuid NOT NULL REFERENCES rockdev.map_3d_baselines(request_id),
  development_session_id uuid REFERENCES rockdev.map_3d_development_sessions(request_id),
  reserved_at timestamptz NOT NULL DEFAULT clock_timestamp(), dispatched_at timestamptz
);
CREATE INDEX map_3d_admissions_provider_time ON rockdev.map_3d_admissions(provider,reserved_at);
CREATE INDEX map_3d_admissions_development ON rockdev.map_3d_admissions(development_session_id);
CREATE TABLE rockdev.map_3d_runtime_bindings (
  request_id uuid PRIMARY KEY REFERENCES rockdev.map_3d_admissions(request_id),
  account_id uuid NOT NULL,credential_version bigint NOT NULL CHECK(credential_version>0),
  selection_revision bigint NOT NULL CHECK(selection_revision>0),result text,
  CHECK(result IN ('VALID','INVALID','NETWORK_ERROR','QUOTA_EXCEEDED','PROVIDER_DRIFT','BROWSER_UNSUPPORTED','UNKNOWN_ERROR'))
);
REVOKE ALL ON rockdev.map_3d_baselines,rockdev.map_3d_budget_state,
  rockdev.map_3d_development_sessions,rockdev.map_3d_admissions,rockdev.map_3d_runtime_bindings FROM PUBLIC;
DO $$ BEGIN
  IF EXISTS(SELECT 1 FROM pg_roles WHERE rolname='rockdev_api') THEN
    GRANT SELECT,INSERT ON rockdev.map_3d_baselines,rockdev.map_3d_development_sessions,
      rockdev.map_3d_admissions,rockdev.map_3d_runtime_bindings TO rockdev_api;
    GRANT SELECT,INSERT,UPDATE ON rockdev.map_3d_budget_state TO rockdev_api;
    GRANT UPDATE(dispatched_at) ON rockdev.map_3d_admissions TO rockdev_api;
    GRANT UPDATE(revoked_at) ON rockdev.map_3d_development_sessions TO rockdev_api;
    GRANT UPDATE(result) ON rockdev.map_3d_runtime_bindings TO rockdev_api;
    -- Retire the parallel admission writer, preserving SELECT for reconciliation.
    REVOKE INSERT ON rockdev.google_3d_load_allowances FROM rockdev_api;
  END IF;
END $$;

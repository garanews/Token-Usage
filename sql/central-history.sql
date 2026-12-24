-- Central Token Usage history. Run as a PostgreSQL administrator; safe to rerun.
--   psql -d token_usage -v ON_ERROR_STOP=1 -f sql/central-history.sql
-- The extension connects as token_usage_plugin, which cannot delete history.
-- Set its password separately: \password token_usage_plugin
BEGIN;

DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'token_usage_plugin') THEN
    CREATE ROLE token_usage_plugin LOGIN;
  END IF;
END $$;

CREATE SCHEMA IF NOT EXISTS token_usage;

-- One row per normalized turn. "counts" holds identifiers and token metrics.
CREATE TABLE IF NOT EXISTS token_usage.turn_counts (
  source text NOT NULL,
  id text NOT NULL,
  observed_at timestamptz NOT NULL,
  counts jsonb NOT NULL,
  PRIMARY KEY (source, id)
);
ALTER TABLE token_usage.turn_counts
  ADD COLUMN IF NOT EXISTS machine text,
  ADD COLUMN IF NOT EXISTS turn_at timestamptz,
  ADD COLUMN IF NOT EXISTS model text,
  ADD COLUMN IF NOT EXISTS provider text,
  ADD COLUMN IF NOT EXISTS project text,
  ADD COLUMN IF NOT EXISTS prompt text,
  ADD COLUMN IF NOT EXISTS response text,
  ADD COLUMN IF NOT EXISTS fingerprint text;
UPDATE token_usage.turn_counts
  SET turn_at = (counts->>'timestamp')::timestamptz, model = counts->>'model'
  WHERE turn_at IS NULL;
CREATE INDEX IF NOT EXISTS turn_counts_turn_at_idx ON token_usage.turn_counts (turn_at);

-- One row per model call, with every usage field the tool reported.
CREATE TABLE IF NOT EXISTS token_usage.usage_events (
  source text NOT NULL,
  event_id text NOT NULL,
  machine text NOT NULL,
  session_id text,
  occurred_at timestamptz,
  model text,
  usage jsonb NOT NULL,
  details jsonb NOT NULL DEFAULT '{}',
  PRIMARY KEY (source, event_id)
);
CREATE INDEX IF NOT EXISTS usage_events_occurred_at_idx ON token_usage.usage_events (occurred_at);

-- Collection progress per history file. A rewritten file starts a new generation.
CREATE TABLE IF NOT EXISTS token_usage.raw_files (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  machine text NOT NULL,
  source text NOT NULL,
  path text NOT NULL,
  generation integer NOT NULL,
  archived boolean NOT NULL,
  head_bytes integer NOT NULL,
  head_hash text NOT NULL,
  synced_bytes bigint NOT NULL DEFAULT 0,
  current_model text,
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (machine, source, path, generation)
);

-- Original JSONL lines, kept as text so they can be restored unchanged.
CREATE TABLE IF NOT EXISTS token_usage.raw_lines (
  file_id bigint NOT NULL REFERENCES token_usage.raw_files (id),
  byte_offset bigint NOT NULL,
  line text NOT NULL,
  PRIMARY KEY (file_id, byte_offset)
);

CREATE OR REPLACE VIEW token_usage.turn_metrics AS
SELECT t.source, t.id, coalesce(t.machine, 'unknown') AS machine, t.turn_at, t.model, t.provider, t.project,
  m.request_input, m.cached_input, m.output, m.reasoning_output, m.total,
  CASE
    WHEN m.output IS NULL THEN NULL
    WHEN m.request_input IS NULL THEN m.output
    WHEN t.source = 'opencode' THEN m.request_input + m.output
    WHEN m.cached_input IS NULL OR m.cached_input > m.request_input THEN m.output
    ELSE m.request_input - m.cached_input + m.output
  END AS without_cache,
  (m.output IS NULL OR m.request_input IS NULL OR t.source = 'opencode' OR m.cached_input IS NULL
    OR m.cached_input > m.request_input OR m.has_partial) AS without_cache_is_lower_bound
FROM token_usage.turn_counts t
CROSS JOIN LATERAL (
  SELECT
    max((e->>'value')::bigint) FILTER (WHERE e->>'kind' = 'request_input') AS request_input,
    max((e->>'value')::bigint) FILTER (WHERE e->>'kind' = 'cached_input') AS cached_input,
    max((e->>'value')::bigint) FILTER (WHERE e->>'kind' = 'output') AS output,
    max((e->>'value')::bigint) FILTER (WHERE e->>'kind' = 'reasoning_output') AS reasoning_output,
    max((e->>'value')::bigint) FILTER (WHERE e->>'kind' = 'total') AS total,
    coalesce(bool_or(e->>'quality' = 'partial')
      FILTER (WHERE e->>'kind' IN ('request_input', 'cached_input', 'output')), false) AS has_partial
  FROM jsonb_array_elements(t.counts->'metrics') e
) m;

-- Days follow the session time zone; use SET timezone to change it.
CREATE OR REPLACE VIEW token_usage.daily_usage AS
SELECT turn_at::date AS day, machine, source, model, count(*) AS turns,
  sum(request_input) AS request_input, sum(cached_input) AS cached_input,
  sum(output) AS output, sum(total) AS total, sum(without_cache) AS without_cache,
  bool_or(without_cache_is_lower_bound) AS without_cache_is_lower_bound
FROM token_usage.turn_metrics
GROUP BY 1, 2, 3, 4;

REVOKE ALL ON ALL TABLES IN SCHEMA token_usage FROM token_usage_plugin;
GRANT USAGE ON SCHEMA token_usage TO token_usage_plugin;
GRANT SELECT, INSERT, UPDATE ON token_usage.turn_counts, token_usage.usage_events, token_usage.raw_files
  TO token_usage_plugin;
GRANT SELECT, INSERT ON token_usage.raw_lines TO token_usage_plugin;
GRANT SELECT ON token_usage.turn_metrics, token_usage.daily_usage TO token_usage_plugin;
DO $$ BEGIN
  EXECUTE format('GRANT CONNECT ON DATABASE %I TO token_usage_plugin', current_database());
END $$;

COMMIT;

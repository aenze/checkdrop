-- Daily totals of usage events. The cleanup job moves events older than 90 days into this table
-- and deletes them; the totals are kept for three years.
CREATE TABLE IF NOT EXISTS app.usage_daily (
  day date NOT NULL,
  project_ref text NOT NULL,
  api_key_id text NOT NULL,
  operation text NOT NULL,
  integration_mode text NOT NULL,
  result_class text NOT NULL,
  requests bigint NOT NULL CHECK (requests > 0),
  units bigint NOT NULL CHECK (units > 0),
  PRIMARY KEY (day, project_ref, api_key_id, operation, integration_mode, result_class)
);

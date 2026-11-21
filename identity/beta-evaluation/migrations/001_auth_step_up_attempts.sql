CREATE TABLE IF NOT EXISTS auth_step_up_attempts (
  user_id text PRIMARY KEY,
  window_start timestamptz NOT NULL,
  attempts integer NOT NULL CHECK (attempts BETWEEN 1 AND 5),
  last_code_digest text
);

REVOKE ALL ON TABLE auth_step_up_attempts FROM PUBLIC;
GRANT SELECT, INSERT, UPDATE ON TABLE auth_step_up_attempts TO raymond_auth_managed_runtime;

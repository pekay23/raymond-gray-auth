CREATE TABLE IF NOT EXISTS invitation_operations (
  operation_id uuid PRIMARY KEY,
  request_digest char(64) NOT NULL,
  recipient_key char(64) NOT NULL,
  recipient_email text NOT NULL,
  display_name text NOT NULL,
  state text NOT NULL CHECK (state IN (
    'queued', 'identity_created', 'delivery_uncertain', 'invitation_sent',
    'enrolled', 'manual_review', 'expired', 'failed'
  )),
  failure_code text CHECK (failure_code IS NULL OR failure_code IN (
    'service-auth-rejected', 'identity-lookup-rejected', 'recipient-lookup-rejected',
    'identity-create-rejected', 'provider-request-rejected'
  )),
  keycloak_user_id text,
  enrollment_checked_at timestamptz,
  expires_at timestamptz NOT NULL,
  resend_count integer NOT NULL DEFAULT 0 CHECK (resend_count BETWEEN 0 AND 1),
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  CHECK (recipient_key ~ '^[0-9a-f]{64}$')
);

ALTER TABLE invitation_operations
  ADD COLUMN IF NOT EXISTS provisioning_group_removed_at timestamptz;

CREATE INDEX IF NOT EXISTS invitation_recipient_lookup
  ON invitation_operations (recipient_key, created_at);

CREATE INDEX IF NOT EXISTS invitation_enrollment_candidates
  ON invitation_operations (enrollment_checked_at NULLS FIRST, updated_at)
  WHERE state = 'invitation_sent' AND keycloak_user_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS invitation_outbox (
  id bigserial PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES invitation_operations(operation_id),
  event_type text NOT NULL CHECK (event_type IN ('create_and_invite', 'resend_invite')),
  state text NOT NULL CHECK (state IN ('pending', 'processing', 'dispatching', 'complete', 'uncertain', 'manual_review', 'expired', 'failed')),
  attempts integer NOT NULL DEFAULT 0,
  available_at timestamptz NOT NULL DEFAULT now(),
  lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  completed_at timestamptz
);

CREATE INDEX IF NOT EXISTS invitation_outbox_pending
  ON invitation_outbox (available_at, id) WHERE state = 'pending';

CREATE TABLE IF NOT EXISTS provisioning_audit_events (
  id bigserial PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES invitation_operations(operation_id),
  actor_subject text NOT NULL,
  event_type text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);

CREATE INDEX IF NOT EXISTS provisioning_audit_operation
  ON provisioning_audit_events (operation_id, occurred_at, id);

CREATE OR REPLACE FUNCTION reject_provisioning_audit_mutation()
RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  RAISE EXCEPTION 'provisioning audit events are append-only';
END;
$$;

DROP TRIGGER IF EXISTS provisioning_audit_append_only ON provisioning_audit_events;
CREATE TRIGGER provisioning_audit_append_only
  BEFORE UPDATE OR DELETE ON provisioning_audit_events
  FOR EACH ROW EXECUTE FUNCTION reject_provisioning_audit_mutation();

DROP TRIGGER IF EXISTS provisioning_audit_no_truncate ON provisioning_audit_events;
CREATE TRIGGER provisioning_audit_no_truncate
  BEFORE TRUNCATE ON provisioning_audit_events
  FOR EACH STATEMENT EXECUTE FUNCTION reject_provisioning_audit_mutation();

REVOKE CREATE ON SCHEMA public FROM PUBLIC;
GRANT USAGE ON SCHEMA public TO provisioning_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT SELECT, INSERT, UPDATE ON TABLES TO provisioning_runtime;
ALTER DEFAULT PRIVILEGES IN SCHEMA public
  GRANT USAGE, SELECT ON SEQUENCES TO provisioning_runtime;

GRANT SELECT, INSERT, UPDATE ON invitation_operations TO provisioning_runtime;
GRANT SELECT, INSERT, UPDATE ON invitation_outbox TO provisioning_runtime;
REVOKE ALL ON provisioning_audit_events FROM provisioning_runtime;
GRANT SELECT, INSERT ON provisioning_audit_events TO provisioning_runtime;
GRANT USAGE, SELECT ON ALL SEQUENCES IN SCHEMA public TO provisioning_runtime;

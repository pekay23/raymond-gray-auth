-- Apply only to the separately approved, isolated Auth staging pilot schema.
-- Never apply this synthetic fixture to production.
-- Isolated synthetic test schema only. Never apply to production without review.
CREATE TABLE employee_invitation (
  operation_id uuid PRIMARY KEY,
  request_digest text NOT NULL,
  email text NOT NULL,
  display_name text NOT NULL,
  state text NOT NULL,
  expires_at timestamptz NOT NULL,
  resend_count integer NOT NULL DEFAULT 0 CHECK (resend_count BETWEEN 0 AND 1),
  claim_digest text,
  issuer text,
  subject text,
  CHECK ((issuer IS NULL) = (subject IS NULL))
);
CREATE UNIQUE INDEX employee_invitation_recipient_active ON employee_invitation(email)
  WHERE state IN ('queued','invitation_sent','delivery_uncertain','enrolled');
CREATE TABLE employee_invitation_action (
  action_id uuid PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES employee_invitation,
  action text NOT NULL
);
CREATE TABLE employee_invitation_audit (
  event_id uuid PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES employee_invitation,
  action text NOT NULL,
  actor text NOT NULL,
  occurred_at timestamptz NOT NULL DEFAULT now()
);
CREATE TABLE employee_synthetic_delivery (
  delivery_id uuid PRIMARY KEY,
  operation_id uuid NOT NULL REFERENCES employee_invitation,
  ciphertext text NOT NULL,
  iv text NOT NULL,
  state text NOT NULL CHECK (state IN ('queued','delivered','void')),
  created_at timestamptz NOT NULL DEFAULT now(),
  delivered_at timestamptz
);
CREATE INDEX employee_synthetic_delivery_pending ON employee_synthetic_delivery(operation_id,created_at)
  WHERE state='queued';

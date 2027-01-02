# Finite standalone staging proof

The protected standalone proof generates a new random gate inside its approved
job. It uploads the gate as a secret binding on the candidate staging version
only. The existing staging gate and its binding are unchanged. No original gate
value needs to be retrieved or copied.

The new gate accepts only the exact staging origin, preview mode, and an
absolute interval of at most 60 minutes. It limits authentication to the fixed
synthetic subject and the registered proof client. Better Auth verifies signed
sessions and pending second-factor cookies. Existing authorization and MFA
checks still apply. Production and other origins reject the new gate.

## Before approval

- Verify the exact workflow and pinned runtime SHA, required reviewer and
  single allowed branch in the protected environment.
- Supply the staging-Worker-only editor token and the finite direct TLS
  connection for the dedicated restricted fixture role through protected custody.
  The role must have 35–60 minutes remaining. No Neon management key is needed.
- The database owner must review and create the exact synthetic fixture,
  separately audit its temporary administrator pregrant, and set the pinned
  audit actor. The pregrant must be less than ten minutes old.
- The runtime role may read the required fixture tables and perform only the
  specific user, credential, session, factor, client and token lifecycle
  operations used by the proof. It must not own the database or schema, inherit
  other roles, or write the managed administrator, realm, client-link or
  membership tables.

## Run and close

Dispatch the exact approved SHA and one-use nonce. The reviewer approves the
run with the matching nonce comment. The job generates and masks its gate,
uploads a version without traffic, verifies its bindings, then activates it
only after the pregrant and baseline checks. The browser verifies the actual
password, OIDC and MFA paths. The job restores the exact prior version even
when the proof fails. It refuses to overwrite an independently changed version.

The owner must verify restoration and revoke the exact synthetic grant and
membership with audit, disable the fixture role, confirm no sessions remain,
and remove the temporary protected inputs. If the runner is interrupted,
the owner must perform the same bounded cleanup. An inactive uploaded version
may retain its encrypted binding in version history; the absolute expiry
renders it unusable. Never extend or reuse the gate.

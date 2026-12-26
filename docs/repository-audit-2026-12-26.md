# RG Auth repository review

## Changes made

- Removed generated deployment staging copies from Git tracking and ignored their directory. The local files remain available to the deployment preparation script.
- Removed ad hoc diagnostic scripts from Git tracking and ignored their filenames. Local copies remain in place.
- Removed unused MFA configuration and CSRF function parameters. Production MFA remains enforced.
- Added a metadata-only repository size report using `node scripts/audit-repository-size.mjs`.

The staged deletions remove files from the next commit. They do not erase Git history. Review historical exposure of any previously tracked operational files through the appropriate security process. Do not open or copy their contents during routine cleanup.

## Findings

| Area | Finding | Recommended follow-up |
| --- | --- | --- |
| Deployment | The staging directory contained stale copies of application code. | Recreate deployment inputs from canonical sources and document how an authorized operator links the staging project in a clean checkout. |
| UI | Hand-maintained browser scripts share a directory with generated bundles. | Separate source and build output, then introduce a reproducible asset build and lint source scripts. |
| Server | Local and hosted adapters duplicate asset maps and response handling. | Extract a shared asset manifest and test every adapter against it. |
| Identity | The managed handler combines request routing, policy checks and provider dispatch. | Split policy helpers by responsibility while preserving denial tests and MFA enforcement. |
| Administration | Lists currently load only the first page in the UI. | Add cursor navigation and fetch individual records for direct detail links. |
| Administration | The provider restricts edits and secret rotation to the client owner. | Surface ownership limitations clearly and plan a reviewed transfer workflow if required. |
| Assets | Multiple high-resolution logo variants and historical Keycloak theme images remain tracked. | Inventory deployment references and retain historical assets until their consumers are verified. |
| Tests | Local browser tests depend on a running fixture and some historical tests assume a specific account state. | Use isolated fixtures and separate unit, browser and infrastructure test commands. |
| Documentation | Architecture records include historical deployment checkpoints with conflicting status descriptions. | Separate current architecture from dated evidence and keep the OIDC contract authoritative. |

## Verification

The focused authentication, control-plane, MFA, provider editor and responsive shell tests passed with synthetic data. This review did not run hosted checks, contact product databases or change production infrastructure.

Review the staged removals before committing. Generated staging files are still present locally. No history rewrite was performed.

## Follow-up implementation

- Added cursor navigation for accounts, invitations and applications. Realm selection loads all realm pages.
- Added authorized record lookups for direct account, realm, invitation and application links.
- Moved record and audit queries into the admin read model and client registration validation into its own policy module.
- Consolidated the local asset manifest and separated editable UI source from generated output.
- Removed private session archives from Git tracking while retaining local copies.
- Moved the dated architecture introduction into the historical verification record.
- Added separate unit and browser test commands and documented the workflow in [development workflow](development-workflow.md).

The provider still requires client ownership for edits and rotation. Historical artwork remains tracked for existing consumers. No production changes or history rewrite were performed.

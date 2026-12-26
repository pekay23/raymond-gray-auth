# RG Auth redesign proposal

**Status — for design review.** Covers the responsive website, personal portal, identity administration and every transition between them. Keep the Raymond Gray logo, colour family and supported identity flows. No implementation or deployment is included.

## Direction

Design around three questions. “How do I continue to my app?” gets a short, focused page. “How do I protect my account?” gets a personal security overview. “Who has access to this application?” gets a searchable administration workspace. Each has a distinct layout, with the same typography, controls and feedback.

The current [entry and account template](../identity/beta-evaluation/web/index.html) puts account management inside the split sign-in layout. The [admin template](../identity/beta-evaluation/web/admin.html) has both sidebar links and tabs, even giving Accounts and Realms conflicting initial selections. Creation forms compete with destinations. Replace both layouts. Preserve the five existing page paths and keep the root a safe entry to sign-in. Treat the website as an identity service. No marketing homepage, public registration or inferred access to other RG products.

## Proposed layouts

Desktop sign-in, 1440 px. Retire the full-height workshop image. Use a quiet pale canvas with the full logo above a white 420 px form. Keep the first useful action visible on short screens.

    Raymond Gray
    Sign in to [verified application]
    [ Continue with Google       ]
    [ Sign in with a passkey     ]
    ───────── or ─────────────────
    Email address
    [                            ]
    Password                 Show
    [                            ]
    [ Sign in                    ]
    Invited for the first time? …

Desktop portal, 1280 px. Use the width for details that help people make a decision. Example shown for an administrator.

    Raymond Gray     Identity administration                [My account ▾]
    ──────────────────────────────────────────────────────────────────────
    Accounts      │ Accounts                              [Invite account]
    Invitations   │ [Find by name or email…]              [Realm ▾]
    Realms        │ Name and email           Realm access       Status
    Applications  │ Alex Morgan              Fleet              Active   ›
                  │ Sam Lee                  No memberships     Active   ›

Mobile, 390 px. Show the current destination and action before any record list.

    [Menu]    Raymond Gray       [Profile]
    Accounts
    [Invite account]
    [Find by name or email…]    [Filter]
    ─────────────────────────────────────
    Alex Morgan                         ›
    alex@example.test
    Fleet · Active

These are layout sketches using synthetic data. Only show statuses, names and filters supported by the authorized response. Label a filter that searches only loaded records.

## Navigation and link placement

| Location | Desktop | Phone and narrow tablet |
| --- | --- | --- |
| Sign-in, verification, consent | Static logo. Method switches below the active form. Cancel or restart below switches when safe. | Same order in one column. No portal navigation while a transaction is active. |
| Personal portal | Logo returns to Account overview. Left rail lists Overview, Sign-in methods and Two-step verification. | Compact header with Menu on left and profile on right. Use the same destinations in a drawer. Overview rows link directly to each task. |
| Administration | Logo returns to Accounts. Single left rail lists Accounts, Invitations, Realms and Applications. Page title and primary action share a row. | Same drawer pattern. Put the primary action below the title. Open record details full screen with a named Back link. |
| Profile menu | Top right on both portal shells. Show identity, My account, Administration when authorized, then separated Sign out. | Same location and order with an accessible button label. Close on selection or Escape and restore focus. |
| Secondary tasks | Place Edit or Manage beside its subject. Put destructive actions at the end of details, separated from Save. | Keep text labels. Stack confirmation actions and keep them clear of the keyboard and safe area. |

Use one navigation model for rail and drawer. Highlight the active section and mark it for assistive technology. Use local fragments such as /account#methods and /admin#applications for sections, with predictable reload, Back and Forward. Preserve existing entry URLs and approved transaction handling. Keep personal data, secrets and authorization context out of new fragments. Restore filters, scroll and focus when returning from a detail. If admin eligibility cannot be determined safely, resolve that dependency before adding a conditional link. Direct admin access always requires server authorization.

## Screen and task inventory

| Screen | Content and next action |
| --- | --- |
| / and /sign-in | Generic “Sign in” unless trusted client details are available. Show configured Google first, available passkey second and the password form inline. Collapse unused gaps. Explain that new invitees use the invited Google address when supported. No dead reset or signup links. |
| Provider return and passkey prompt | Show progress during handoff. On cancellation return to the chosen method with alternatives. On failure give a safe retry without exposing provider diagnostics or account existence. |
| /mfa challenge | One paste-friendly code field, Verify, Use a recovery code, then Return to sign in. Recovery mode explains single use and links back to authenticator. Distinguish expired sign-in from an incorrect code. |
| Authenticator enrollment | Three screens for start, QR plus manual setup and verification, then one-time recovery codes with save confirmation. Make manual setup easy on the same phone. Exclude sensitive values from persistent UI state and recordings. |
| /consent | Identify the requesting app and current account, explain requested scopes in plain language, show Allow and Decline together. Block approval while details are missing. Preserve the existing denial response. |
| /account overview | Show signed-in identity, sign-in methods and two-step status with direct Manage links. Prioritize incomplete setup. Avoid decorative metrics. |
| Sign-in methods | Separate password, linked Google and passkey rows with current state and supported actions. Open focused forms for setting a password, explicitly linking Google and managing passkeys. Explain unavailable actions. |
| Two-step verification | Show enrollment status and supported setup path. When fresh verification is required, explain why, verify via the existing flow and resume the intended safe view. Never replay a mutation automatically. |
| Accounts | Default admin landing. Search and filter, inspect an account, review explicit realm memberships and expose only supported management actions. Confirm session revocation with the affected account named. |
| Invitations | Invite account appears on Accounts and Invitations and opens one form. Select realms explicitly, review email and access, create, then show result and Invite another. Distinguish this session’s results from history and creation from email delivery. |
| Realms | List first, Create realm at the top. Detail presents available membership and client relationships with links to the corresponding record where supported. Explain the boundary of a realm. |
| Applications | Registered apps list, details and Register application. Place Connect existing client beside registration as a secondary action. Review realm, client type and exact redirect values before submission. Preserve any one-time secret display protections. |
| Sign-out, denial and interruption | Explain central sign-out scope. Give a safe sign-in destination. Distinguish expired session, missing realm access, restricted admin and temporary outage. Offer My account when still authenticated. Never imply that a product session was cleared without evidence. |

Every data view needs loading, empty, filtered-empty, partial failure and retry states. Keep errors beside fields and announce the summary. Show durable confirmation near the changed record. Disable duplicate submissions and reconcile uncertain results before offering another attempt.

## Visual system and responsive rules

- Reuse approved logo artwork with its original proportions. Use the full mark on light backgrounds and the approved compact mark where width requires it. Retain existing favicons.
- Start from [current shell colours](../identity/beta-evaluation/public/assets/auth-shell.css). Navy #122b3d for headings and navigation, teal #025575 for actions, #013e58 for hover, ink #182d3b, muted #526572, canvas #f3f6f7, white surfaces and #d1dbe0 dividers. Validate control boundaries separately. Pair semantic colours with icons and text.
- Keep Inter with system fallbacks. Use 32/38 px desktop titles, 26/32 mobile, 16/24 body and 14/20 metadata. Use 8 px spacing increments, restrained corners and simple dividers. Reserve elevation for overlays.
- At 1024 px and above use a 232 px rail. From 768–1023 use a drawer and retain tables only where they fit. Below 768 use 16–20 px gutters, full-width forms and labeled record rows. Wrap long identifiers and redirect URIs without truncating values needed for review.
- Target WCAG 2.2 AA. Use at least 44 px touch targets, visible focus, reduced motion, keyboard navigation, password manager support and live feedback. Test zoom, landscape, soft keyboards and long text. No horizontal page scrolling at 320 CSS px.

## Sequence and review gates

1. **Baseline.** Map each rendered state, action, asset and test selector across both templates, inline scripts, public assets and serving adapters. Confirm which code each build actually serves. Record local synthetic reference screenshots and a link inventory. Check admin eligibility, record capabilities, invitation delivery and trusted client name availability.
2. **Design review before implementation.** Produce paired desktop and phone mockups for sign-in, MFA, account overview, Accounts and invitation review. Walk through invited sign-in, recovery, changing a method and granting realm access. Review the image-free sign-in direction, method order and four admin destinations. Extend the approved layouts to all remaining rows and states above.
3. **Shared shell.** Extract common tokens, form controls, feedback, menus, drawers and record patterns. Keep identity handlers intact. Verify asset loading and keyboard behavior in both templates.
4. **Migrate by journey.** Deliver sign-in through consent first, personal security second, then administration by destination. Keep prior templates recoverable until each journey passes. Remove duplicate navigation and obsolete styling after parity checks.
5. **Acceptance.** Use isolated synthetic fixtures. Compare 320, 390, 768, 1024 and 1440 px screenshots. Exercise keyboard and screen reader flows, missing providers, canceled prompts, stale MFA, consent refusal, unauthorized deep links, cross-realm denial, double submission, refresh and sign-out. Verify each old task has a reachable replacement and every visible link works. Use CodeGraph affected and verify coverage against account, MFA, web, OIDC, control-plane and admin browser tests. Record gaps separately from passing evidence.

Follow [architecture](architecture.md) and the [OIDC contract](oidc-client-contract.md). Retain Better Auth ceremonies, explicit linking, invitation-only enrollment, fresh MFA checks and exact callback handling. Product roles and permissions stay in each product. No new claims, provisioning, live identity checks, hosting changes or production rollout belong to this design phase.

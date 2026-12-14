# JOB-106 · Personal agenda, invitations and Calendar duplicate review

- status: review
- priority: P1
- dependencies: shipped public signup, trip access, calendar and AI model registry
- claimant: Codex, 2026-12-14 06:39 UTC
- branch: agent/JOB-106-workspace

Authorized personal workspace pilot, phases 1–5. Flexible dates, trip overlays, personal events and event-only invitations. Renewable trip sessions, 24-hour onboarding, seamless trip switching and explicit Google imports with model-assisted duplicate advice. Preserve [trip membership and audiences](../DESIGN.md) and all existing data. No public trips, group invites, independent financial ledger or automatic merges. Verify scoped rollout, application, migration and SDK/client workflows on disposable fixtures, then CI and release health. No user data in source or tests.

## Verification and docs impact

- Local `pnpm check` passed with three Vitest workers, including guarded PostgreSQL upgrades, build and smoke. Focused auth, planner, quota, consent and import tests; private maintenance suite exercises tier successors. Google/provider responses use fixtures, not personal credentials.
- Production-mode local browser: synthetic no-trip accounts, 24-hour deadline, non-pilot denied, personal event, invite/read-only response, hide/restore, two trips, session rotation without document reload, sign-out, phone and desktop. Verify CI, backup, migration, rollout and exclusive enrollment per [deployment](../DEPLOYMENT.md#personal-planner-pilot).
- Updated [planner](../WORKSPACE.md), product, navigation, roadmap, membership, architecture, AI use, Calendar, security, privacy, database and operating docs, contributor guidance and changelog. Reviewed documentation inventory: no changes to provider onboarding, MCP contract, map, trip expenses, backups, work scheduling, public non-pilot screenshots or historical evidence. No documentation deferred.

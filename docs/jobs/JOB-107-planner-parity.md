# JOB-107 · Personal planner in the trip layout

- status: review
- priority: P1
- dependencies: deployed JOB-106
- claimant: Codex, 2026-12-18 01:14 UTC
- branch: agent/JOB-107-planner-parity

Use [the trip UI](../UI_LAYOUTS.md) for the [personal planner](../WORKSPACE.md) with a private home address instead of lodging and personal AI planning. Keep existing dates, Calendar import, invitations, permissions and data. No synthetic trip, shared ledger, expanded enrollment or operator-funded AI. Check localization, access, model choice, drafts, responsive browser flows, guarded PostgreSQL and pnpm check before release. Forward recovery preserves data.

## Verification and docs impact

- Local `pnpm check` on a disposable database, focused shell/AI checks, build and smoke. Database tests include stale and concurrent writes, changing permissions, scoped history, free limits and own-key image processing with provider fixtures. The separate model updater tests the 0081 checkpoint.
- Browser on the local standalone build: synthetic Google identities, no-trip pilot, non-pilot restrictions, Home, read-only invitations, hide/restore, Calendar duplicate checks, AI preview/confirm/history and seamless trip switching. Phone, tablet and desktop; English, German and Cantonese. No live model calls or real accounts.
- Release through CI; verify backup, migrations and rollout. For recovery retain both additive migrations and follow [pilot controls](../DEPLOYMENT.md#personal-planner-pilot).
- Updated contributor guidance, product, decisions, planner, navigation, AI contracts, architecture, schema, operations, security, privacy, indexes, roadmap and changelog. Reviewed the full documentation inventory; no changes to guest access, MCP, trip funding, expense workflows, maps, weather, backup policy, non-pilot screenshots or historical evidence. Nothing deferred.

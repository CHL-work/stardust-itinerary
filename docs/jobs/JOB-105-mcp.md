# JOB-105 · Personal AI connectors

- status: review
- priority: P1
- dependencies: shipped AI proposals, accounts and member visibility
- claimant: Codex, 2026-12-14 04:14 UTC
- branch: agent/JOB-105-mcp

Explicitly requested: connect a person's own AI client to Stardust via remote MCP. Provide OAuth, revocation, scoped planning data and validated change requests, discoverable setup and tests. Keep [role and approval rules](../DESIGN.md), [application-owned writes](../AI_AND_AGENTS.md) and all provider credentials separate. No proxying subscriptions, unattended client inference or daily-life workspace in this job.

Acceptance: only consented trips and current audiences; idempotent, audited, checked event and bill operations through the app; no paid fallback. Verify via disposable PostgreSQL, protocol tests, full check, CI and release probes. Migration, rollback, risks and documentation impact to be recorded after verification.

## Implementation and documentation impact

- See the [connector contract](../MCP.md), [decision](../DECISIONS.md#d-116-delegated-planning-via-mcp-december-13-2026), changelog, job and documentation indexes. Updated design, architecture and implementation, roadmap, AI contract/tab, identity, threat model, privacy, deployment, database and documentation inventory.
- Reviewed remaining policy areas. No provider, model, in-app funding, key storage, calendar, map, notification, communications, trading, language-loading, infrastructure or CI workflow changes. The README screenshots' existing flows are unchanged. No deferred document needed; external provider approval and client availability are separate.
- Migration 0076 follows the model upgrades in the upgrade matrix. Keep it in place for rollback; see connector contract. Synthetic data only. No vendor acceptance or hosting-plan access is implied by a successful protocol test.

## Verification · 2026-12-14 UTC

Local `pnpm check` passed (6,513 tests in 293 files, disposable PostgreSQL upgrade and application suite, production build and standalone smoke). The official MCP TypeScript SDK 1.32.2 connected to that local build via discovery, dynamic registration, PKCE and consent, listed six tools, read an example trip and submitted a synthetic proposal. The maintenance publisher's 13 checks passed, including the public migration matrix. Check the release commit's CI and deployment runs for production evidence. No real user grants or bookings used for tests.

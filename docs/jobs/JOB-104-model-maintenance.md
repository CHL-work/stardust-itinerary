# JOB-104 — Daily model maintenance

**2026-12-14 · gpt-6.3-astra, claude-fable-5-2:** verified catalog and price tables; release requires the full disposable-database check and public CI. Docs impact: current model references, source evidence, migration notes and changelog. No change to hosting, credentials, roles, localization policy, or other product contracts.

- Status: review · Priority: P1 · Claimant: Codex · Started: 2026-12-14 03:10 UTC
- Branch: agent/JOB-104-model-maintenance · Depends on JOB-103
- Owner request: trusted private discovery using a ChatGPT plan, no paid API fallback. Push compatible updates only after tests; use the existing [deployment](../DEPLOYMENT.md).
- Scope: review the SDK catalog and lockdown, document the external workflow and tested update contract. The public app receives no subscription credentials. No change to funding, permissions, model tiers or trip data.
- Acceptance: compatible stable successors only, preserve pricing history and stale choices, recheck routine models, verify rejection and deployment gates. Follow [AI boundaries](../AI_AND_AGENTS.md) and [migration compatibility](../DATABASE.md#compatibility-checkpoints).

## Verification and rollback

Private tests cover credential isolation, quota refusal, live-search requirements, exact vendor IDs and standard prices, rejected changes and a ten-tier migration matrix. Public checks: CLI lockdown and loopback structured output, `pnpm check` with disposable PostgreSQL, then the normal CI and deployment gates. These tests do not prove access on an individual user's API key.

Disable the private schedule to stop future updates. The SDK change alone has no schema change; future catalog releases require the [forward recovery procedure](../DEPLOYMENT.md#model-maintenance).

Docs impact: changelog, job index, roadmap, D-115, release and SDK notes, AI catalog, usage, destination lookup and dated sources. Other inventory areas including public CI, self-hosting, identity, privacy, product features and UI do not change. No deferred documents.

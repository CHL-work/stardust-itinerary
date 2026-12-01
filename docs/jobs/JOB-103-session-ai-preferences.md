---
id: JOB-103
title: Two-week sessions and remembered AI choices
status: done
priority: P1
depends_on: [JOB-101]
claimant: Codex
started: 2026-11-29T06:48Z
branch: agent/JOB-103-session-ai-preferences
---

## Scope

The owner requested a 14-day rolling sign-in renewed by app use; free models hidden by default after saving a usable provider key, with a Settings override; account-scoped remembered chat model choice; and current documented OpenAI/Google model replacements. Guest expiry, authorization, funding, secret isolation and historical usage remain intact.

## Acceptance and verification

- Active signed-in accounts receive another 14 days on activity; expired/revoked sessions never revive. Guests retain their fixed 24-hour lifetime.
- A validated saved key hides free choices by default; a self-only setting shows them again. Without a usable own key free choices remain available. Never silently charge a different provider or persist another account's choice.
- Remember the last admissible chat choice, including a named free model, across sessions. Missing paid keys or explicitly hidden free choices use a clearly displayed eligible default; an unavailable named free model remains selected and blocks sending until the user chooses another, never silently falling back to a paid model.
- Check current provider documentation, preserve model aliases/history, migrate current settings when needed, and retain the dependency release-age gate and provider lockdown.
- Unit, disposable PostgreSQL integration, build/smoke and documentation checks; no real trip writes or paid inference without separate authority.

## References

[Identity](../IDENTITY_AND_SECURITY.md), [AI tab](../AI_TAB.md), [keys](../AI_KEYS.md), [AI contract](../AI_AND_AGENTS.md), [database](../DATABASE.md), [documentation policy](../DOCUMENTATION_POLICY.md).

## Verification, compatibility and documentation impact

- Final release `pnpm check` passed on December 1, 2026: ESLint, TypeScript, 289 files / 6,434 unit tests, destructive integration checks against a newly created loopback-only disposable PostgreSQL 17 database, production build and local smoke. This repeats the November 29 full pass and adds rolling-upgrade regressions. No real trip data was used.
- Integration checks cover expiry after lock waits, guest ceilings, completed-trip access, onboarding, revoked/suspended identities, account isolation, validated/decryptable keys, picker revisions, independent routine settings, and exact 0071 → 0072 → 0073 upgrades. New Google selections require fresh search verification while old request/lookup evidence stays unchanged.
- Installed Codex 0.172.0 feature-report and synthetic loopback Sol/Astra transport tests passed, including strict schema and reviewed tool restrictions. Tests made no live paid inference or production-data writes. Regional Vertex/model access still depends on the user's provider account.
- Documentation link/anchor and whitespace checks passed. Independent review found and fixed an unavailable named free selection silently becoming a paid default; loading/error/removed-model cases now retain the free selection and block sending.
- The first release CI blocked deployment on an unhandled cleanup abort in the synthetic CLI transport test. The test now drains streamed events through process exit instead of aborting after SDK disposal; deadlines and transport assertions remain strict. This changes only the test harness, not provider behavior or production data.
- Compatibility: 0072 is additive; old builds ignore picker columns. A retiring pod can still write an old Google selection after 0073: current readers normalize it, keep checks paused, and require a fresh same-provider verification. Unit and database tests cover this race, opt-outs and concurrent claims. After 0073, a recovery image must retain every applied migration file and a Gemini-4-aware runtime, or explicitly map current selections to supported models and pause checks. Never rewrite request history or migration receipts. Session changes need no SQL migration; legacy valid sessions upgrade only on foreground renewal, not through bulk extension. Rolling back does not undo already issued expiry deadlines.
- Accepted for the main release under the owner's December 1, 2026 standing instruction to push/deploy completed requested changes without another approval question. JOB-102's SDK work is included. CI and rollout verification remain mandatory; use the [deployment workflow](../DEPLOYMENT.md#releases), not direct production edits. GitHub Actions records the exact commit's CI, backup, migration and rollout outcome; do not infer current runtime health from this job's completion status.

Documentation impact: updated AGENTS/CLAUDE, CHANGELOG, deployment authority/recovery guidance, documentation index/policy, design/decisions/roadmap, architecture/implementation, database, identity/security/privacy/public accounts, AI/keys/tab, flight status, destination defaults, feedback SDK evidence, sources and job records. Reviewed but unchanged: README/screenshots/case study; self-hosting/infra/CI; custom instructions and retired preference history; Activity; AI proposal/hours/research/booking/image/recovery/failure/history contracts; communication/Calendar/maps/weather/disruptions/event-local times; expense/repayment/card/layout/localization contracts; job-system and skill instructions. Localization packs changed only for the new setting. No documentation is deferred.

---
id: JOB-103
title: Two-week sessions and remembered AI choices
status: review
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

- Final `pnpm check` passed on November 29, 2026: ESLint, TypeScript, 289 files / 6,431 unit tests, destructive integration checks against a newly created loopback-only disposable PostgreSQL 17 database, production build and local smoke. The first full pass also passed; the final pass includes the removed-free-model funding regression. No real trip data was used.
- Integration checks cover expiry after lock waits, guest ceilings, completed-trip access, onboarding, revoked/suspended identities, account isolation, validated/decryptable keys, picker revisions, independent routine settings, and exact 0071 → 0072 → 0073 upgrades. New Google selections require fresh search verification while old request/lookup evidence stays unchanged.
- Installed Codex 0.172.0 feature-report and synthetic loopback Sol/Astra transport tests passed, including strict schema and reviewed tool restrictions. No live paid inference, provider-quota claim or production change. Regional Vertex/model access still depends on the user's provider account.
- Documentation link/anchor and whitespace checks passed. Independent review found and fixed an unavailable named free selection silently becoming a paid default; loading/error/removed-model cases now retain the free selection and block sending.
- Compatibility: 0072 is additive; old builds ignore picker columns. After 0073, keep a Gemini-4-aware runtime or explicitly map current selections to supported models and pause routine checks before an approved rollback. Never rewrite request history. Session changes need no SQL migration; legacy valid sessions upgrade only on foreground renewal, not through bulk extension. Rolling back does not undo already issued expiry deadlines.
- Release state: local implementation only; awaiting owner authorization to push/deploy. JOB-102's SDK work is included in this branch.

Documentation impact: updated AGENTS, CHANGELOG, documentation index/policy, design/decisions/roadmap, architecture/implementation, database, identity/security/privacy/public accounts, AI/keys/tab, flight status, destination defaults, feedback SDK evidence, sources and job records. Reviewed but unchanged: README/CLAUDE/screenshots/case study; hosting/infra/CI; custom instructions and retired preference history; Activity; AI proposal/hours/research/booking/image/recovery/failure/history contracts; communication/Calendar/maps/weather/disruptions/event-local times; expense/repayment/card/layout/localization contracts; job-system and skill instructions. Localization packs changed only for the new setting. No documentation is deferred.

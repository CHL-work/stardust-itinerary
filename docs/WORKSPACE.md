# Personal planner · limited pilot

**Start at `/workspace`.** The root opens it for enrolled Google accounts. Other accounts keep the trip app, except for their own invitation inbox. A pilot is not a trip permission, operator privilege or AI-funding grant. Guests have no planner access. See [access and operations](DEPLOYMENT.md#personal-planner-pilot).

## Everyday use

- Pick any date, swipe or tap Today. Day/week/month/agenda share a cursor. The device time zone determines the displayed date range. Cards use the event's own clock; all-day dates never shift. A midnight ending does not occupy the following day.
- Personal events belong to one account. Add a time or an all-day range, optionally an end, location and notes. An unshared event is implicitly private; only shared items carry a sharing badge. There is no automatic trip, no trip-day limit, and no personal expense ledger.
- Trips are focused views. A bounded read projects currently visible events across active memberships, including visible pending proposals. A trip badge opens the source trip and date, never a copy. Trips are members-only. No RSVP or hiding. Viewers still read trip-visible events and posted bills, not private content outside their audience. Existing review-only access is not an agenda entitlement.
- Enter an email to invite someone to **one personal event**. Use the mail app action or copy the generated link. Stardust does not run a mail delivery service or reveal whether the address is registered. Sign in with the matching verified Google email; new accounts follow normal signup. A preview never joins anything. An invite lasts seven days and is consumed on a response. Only the organizer manages sharing, renews an invitation or removes access. Read-only by default; editor is an explicit advanced choice. Invitees may decline or hide an accepted event without changing other calendars.
- `/api/workspace` is private and uncached. Session, Google identity, suspension, organizer eligibility, invitation and trip audience are checked on the server. Existing trip MCP grants, AI contexts, public offline snapshots and expense ledgers do not include personal plans. History and soft removal preserve revisions.

## Import

Select a day and a primary Google Calendar event. Use an account connection or the active trip's authorized connection. Sign-in itself grants no Calendar access. The picker checks the source again, uses account/occurrence receipts to suppress linked items and asks before saving. If the personal grant expires, reconnect or disconnect from the picker. Disconnect removes the planner credentials only; imported events and trip connections stay intact. It does not write to Google or continuously sync changes. Trip imports retain their own permission and approval rules.

For pilot imports, a nearby candidate triggers a tool-free similarity check. Exact duplicates by title and time are flagged even on provider failure. Suggestions never merge, delete or modify existing events. Skip the import or keep a separate event and correct it if needed. Recheck on source changes. A disabled trip's content is excluded from model review. Only sanitized title/location and comparison features are considered on a personal key. Without a key, free checks use numerical/boolean features only, never raw titles, addresses or notes. Model priority: own OpenAI Sol (medium), own Anthropic Sonnet, own Google Neon, else eligible free under shared limits. A failed paid call does not switch payers. No sponsored or borrowed keys. The daily updater follows the registry's same tiers.

## Code map

[Identity](../src/lib/workspace/auth.ts) · [agenda](../src/lib/workspace/agenda.ts) · [event commands](../src/lib/workspace/events.ts) · [Calendar import](../src/lib/workspace/calendar-import.ts) · [duplicate checks](../src/lib/workspace/calendar-ai.ts) · [UI](../src/components/workspace/workspace.tsx) · [database tests](../tests/database/workspace.mjs).

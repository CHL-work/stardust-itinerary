# AI Harness and Agent Boundaries

[Personal AI](WORKSPACE.md#personal-ai) is a separate tool-free account route. It cannot spend trip funds or write to a trip. The server validates the entire event draft again when the user confirms.

[Planner duplicate review](WORKSPACE.md#import) is separate from chat. It has no tools, write path or chat history; paid comparisons use the importer’s own eligible key, free comparisons only numeric and boolean features.

Current implementation reference. [Architecture](ARCHITECTURE.md#ai-transport-boundary) owns timing/topology; linked topic documents hold detailed contracts. Evaluation results are not provider availability claims. Funding selects an own, shared or operator API key, or a separate keyless free context.

## 1. Separate planning, provider and development trust domains

User keys belong to immutable accounts, entered through Settings. Optional Secret Manager storage preserves KMS account/provider binding, with only references in PostgreSQL; it does not change funding or sharing. See [key storage and lifecycle](AI_KEYS.md). The in-app AI never gets access to the secret-store API.

The provider-neutral planner uses the official OpenAI Codex SDK and Claude Agent SDK adapters and a direct Gemini REST adapter. Each request runs on the key `getAiPolicy` chooses:
- the requester's own key (JOB-061);
- a trip owner's key shared with them (JOB-063);
- the server operator's keys in an operator-sponsored trip;
- or no key, when Free AI is chosen or is the only enabled funding route (JOB-086).

A user's key travels in a per-request credential context and never reaches other requests; operator-funded calls run in an explicit operator context, and a call outside any context is refused. On their own key, users choose the chat effort; Default keeps each model's tuned effort ([the AI tab](AI_TAB.md#effort)). SDK subprocesses receive only an allowlisted environment; Gemini runs in-process with Google Search grounding as its only tool, and every query it reports must pass the same public-subject gates as the other providers. No private endpoints, token harvesting, arbitrary shell/file/network tools, database-write tool, GitHub/cloud credentials or deployment capability enter app chat. Application code alone validates/persists/applies typed proposals.

Trip ownership is not platform-operator authority. General operator-funded planning requires the current entitlement checks; privileged model selection and app prompt-cap exemption require the configured operator **and active trip ownership**. Other entitled members/co-owners remain on `gpt-6.2-sol`, with owner-configurable 1–1000 prompts/UTC day (default 20). Provider account limits still apply. Unsponsored trips never gain operator funding, for planning or disruption checks, simply by creation; there, members use their own/shared key or the optional free service. [Funding](PUBLIC_TRIPS_AND_MEMBERS.md#ai-funding-is-not-a-trip-role).

The separate destination-default lookup is an explicit exception for all eligible authenticated creators: public-place-only, tool-free Sol/low, bounded account quota/cache and form suggestions, not planning or auto-creation. [Destination defaults](TRIP_DESTINATION_DEFAULTS.md).

The code registry in `src/lib/app/types.ts` is authoritative: Sol is initial/fallback owner default; Astra is opt-in, not automatic fallback. [Current model IDs and efforts](../src/lib/app/types.ts) are updated through [model maintenance](DEPLOYMENT.md#model-maintenance). Older selections resolve through the same registry. Unknown stored trip defaults use Sol; unknown request IDs are rejected. Historical requests retain actual models and historical prices. Model replacements never grant funding or approval rights. See [compatibility](DATABASE.md#compatibility-checkpoints), [SDK verification](IMPLEMENTATION.md#2-stack) and [dated provider evidence](SOURCES.md).

The chat picker remembers the account's latest admissible selection across trips and sign-ins. A usable own key hides free choices by default; **Settings → AI model choices → Show free models** restores them. Missing/unreadable keys do not hide free choices. Missing paid keys or hidden free choices use a visibly eligible default; an unavailable named free model stays selected and blocks sending until the user chooses another. Catalog changes never silently convert a free request into a paid one. [Picker contract](AI_TAB.md).

## 2. Request flow and observability

1. Authenticate exact bound user/trip/conversation; validate locale, input/images, current funding/role/quota and payload-bound idempotency.
2. Admit under short locks and persist request identity. One active request per bound user across trips; different users may run concurrently.
3. Build current authorized trip/day/member/event context, recent conversation/checkpoint, one manual-instruction snapshot and any valid clarification draft. Database trip-local today/tomorrow are authoritative.
4. Extract normalized pictures if present, using the same selected model without tools. Sanitized facts are untrusted input; raw images never enter public research.
5. Run planning; optionally perform one isolated same-model public-research round and a no-tools finalization, plus only the narrowly permitted timestamp repair.
6. Validate all typed proposals, exact dates/references/audiences/money and current authorization; atomically persist proposals, completion envelope and audit.
7. Return or recover the stored answer by self-only status GET after phone suspension; never automatically resend the prompt.

Text/image work ceilings are 180/225 seconds; research/finalization share that budget, route ceiling is 300 seconds, active fence 600 seconds. [Timing](ARCHITECTURE.md#ai-transport-boundary) · [recovery](AI_REQUEST_RECOVERY.md).

Requests record original restricted prompt/result, exact actor, model/transport/authentication/billing basis, reported usage, latency, proposal links and append-only lifecycle. Safe failures distinguish rate limit, authentication/setup, unavailable model, temporary failure and invalid output. Unknown usage is not zero or a made-up invoice price. Same-user busy/policy-denial records are zero-provider non-conversation events; blocked attempts do not consume an additional prompt slot. Deterministic off-topic replies do count normal app quota. [Failures](AI_PROVIDER_FAILURES.md).

Owner operational logs do not make every member's private image/history readable. User-facing conversation browsing is self-only and identity-aware; owner request-audit permissions are separate. Never print private prompts/results or credentials during debugging.

## 3. No-AI operation

Manual itinerary/expense/member/Calendar workflows remain usable when AI is disabled, unauthenticated or provider-limited. Disabled AI must explain its state without silently switching provider, model or billing. [MCP](MCP.md) is a separate authorization path, not a funding fallback. Disabling trip AI revokes it.

## 4. Proposal, not direct mutation

The model returns zero to 20 typed proposal envelopes. Multi-proposal batches are **create-only**, mixing itinerary items and standalone/nested expenses. Existing canonical itinerary update/cancel/restore is single-proposal; `update_pending` edits an existing visible event proposal. AI **cannot update/void a canonical expense**, change trip settings, manage members or approve its own proposal.

Preflight parses the complete batch before its first write. Harmless aliases and lossless explicit-offset normalization are allowed; unknown IDs, impossible dates, ambiguous participants and unsupported privacy fail closed. Completion rechecks current role/membership/trip range/revisions after provider I/O; no database lock remains held during external calls.

Every AI create remains pending even for owners, except in a request the requester pays for (below). Image-derived changes and pending-event AI edits require owner review, except image-derived creates and owner edits in a request the requester pays for. Validated text-only owner canonical-event update/cancel/restore may still follow the existing fast path; do not claim that broader all-edits-pending or editor approval has shipped.

**Requests the requester pays for (JOB-070, D-085; JOB-072, D-087).** When the requester's own key pays, or the server's keys pay for the platform operator's own request, the request is theirs to direct:

- **Any topic:** the deterministic off-topic gate is skipped, and the model is told to help with anything, answering non-trip questions in message without proposals.
- **Linked pages:** the server reads up to three public pages linked in the request (`src/lib/ai/linked-pages.ts`) and supplies their title, description, structured event or place data (JSON-LD) and text as untrusted `LINKED_PAGES_JSON`.
  - It never reaches anything but the public internet: http(s) on ports 80 and 443 only, every resolved address public, the connection pinned to the checked address, and redirects re-checked.
  - Limits: 8 seconds, 1.5 MB, and HTML or text only.
  - Links that the reservation-secret inspector treats as private stay redacted and unread.
- **New items added directly:** a validated AI create is added at once when the requester could add the same item by hand. That means always for an owner, through the ordinary owner review; and for a member with direct itinerary (or expense) permission and no required approval, including for a linked expense. New items from pictures are added the same way, and an owner's picture-based edits apply directly. Edits of pending items and deletions keep their usual review, and so do shared-key requests and other requests on the server's keys.

### Free AI for every account (JOB-086, D-098)

**Comparison with `dsh-our-free-model`:** Stardust uses the same documented anonymous Kilo route, not the entire plugin or its OpenCode client-emulation/relay routes. This is not guaranteed free access to the paid GPT, Claude or Gemini lineup. Model availability comes from the live eligibility filters below; [dated comparison evidence](SOURCES.md#november-8-2026-free-model-comparison) distinguishes catalog listing from an actual inference test.

With `FREE_AI_ENABLED=true`, every active member and guest may choose an individual supported free model. The composer defaults to free without a saved own key, even if shared/operator funding exists. Paid choices appear only for providers whose key the user has saved (also in Settings model selectors). Legacy clients that omit a model retain the existing server funding order. A free failure never charges a key, and an unavailable explicit choice never silently becomes a different model. The historical `guest-free` slot remains in stored requests but is not an owner/shared default. Canonical settings override legacy `GUEST_FREE_AI_*`; an existing legacy enabled flag now has all-account scope.

The authorized overview exposes `ai.freeAi = {model, limit, remainingToday, isDefault}`, or `null` when unavailable by policy; `isDefault` describes legacy automatic funding, not the current own-key-only picker. `GET /api/trips/[tripId]/ai/free-models` returns safe IDs/labels and a suggested default from the same five-minute catalog, after current membership/account/trip checks; it never blocks overview loading. The composer fetches on demand, and a failed list loads again the next time the AI tab opens (D-109). POST uses `model: "guest-free"` plus optional `freeModel`; the exact selection participates in the delivery hash and audit and is revalidated against the catalog before inference. An explicit choice uses only that model. `FREE_AI_MODELS` controls legacy automatic fallback order, not the complete picker list.

- **Transport:** documented Kilo anonymous chat completions, no key/account/spoofed identity, one fixed HTTPS gateway, no redirects. A fresh catalog (cached at most five minutes) must confirm `isFree` and zero in every price field. NVIDIA, opaque/automatic routing and restricted trial models are excluded. The ordered defaults are Reflection Beam, ERNIE 5.5 Flash, then Particle-1 (D-111), the models that returned valid plans on November 16, 2026; listing is not a guarantee of availability. No catalog or eligible model means a safe failure, not paid fallback.
- **Output capabilities (JOB-092, JOB-099):** use native JSON schema when advertised, JSON-object mode when supported, otherwise a schema-bearing prompt without unsupported API parameters. The same parser-derived schema and application validation apply in every mode; native-schema metadata is not an authorization boundary. The schema is sent in a dialect free providers compile: no nested `$schema`, and one string constraint per subschema (`format`, else `pattern`, else lengths), since grammar compilers refuse zod's pairs. When a provider refuses the native schema itself, the same model gets the schema as JSON-object instructions in one more reserved attempt, and the server remembers that refusal for an hour; other failures and rate limits behave as before. Requests have bounded schema/body sizes and at most one format-only retry, without replaying invalid output; successful-turn token totals include both returned attempts, and unknown usage stays unknown. Explicit selections never switch models. The November 16 catalog also admits Cohere North Mini Code, Ling 3.2 Flash, dots.3 note and Liquid LFM3, which did not complete the planning check ([evidence](SOURCES.md#november-16-2026-free-model-check)); this does not grant access to other providers' client-only or account-funded routes.
- **Data:** the user sees a retention notice. `free-context.ts` projects trip-wide timing/location facts; excludes private events, notes, stored URLs, existing expenses and saved instructions; and aliases member names unless the user names them. Only prior free turns are eligible memory, never a paid/shared checkpoint or paid creation draft. The current prompt may itself contain sensitive data, so minimization is not anonymization: users should not submit confidential information.
- **Capabilities:** text planning only, no images, linked-page fetch, search, research, venue-hours lookup or background calls. Code discards free-model research requests, source claims and checkpoint output; model instructions cannot enable those paths. Free creates and edits require owner review, including an owner's requests. Nested patches still pass the ordinary schema, authorization, exact-money and revision checks. Escaped text renders line breaks safely; durable recovery remains unchanged.
- **Output guidance:** `free-output-schema.ts` derives typed nested patches from the ordinary parser contract and narrows member/day/event/proposal references to the minimized context. Equal shares stay omitted for deterministic calculation, and every amount says that yen has no minor unit (JOB-099). This helps generation; it grants no authority, adds no expense-edit operation and never replaces final access, money or concurrency validation.
- **Limits:** ten requests/account/UTC day by default. Shared across every web replica, instance admission caps and actual upstream-attempt caps default to 60/rolling hour and 500/UTC day. Fallback and retries reserve an audited attempt before each POST, under a short lock released before I/O. A 429 stops fallback; no identity/egress rotation. Free use does not consume a trip's paid allowance, including deterministic off-topic replies and setup-failure receipts. Receipts retain `credential_source = 'free'` and the actual model when one ran.

The topic limit protects the operator's or a sponsor's money; privacy rules for other members, the output schema and the funding rules still apply in full.

**Flights (JOB-082, D-094).** A flight is a transport event with `flight` details: the flight number (such as JL123) and, when known, the airline, departure terminal, departure gate and arrival terminal. Unless the request gives the terminals, the model looks them up for the flight's date, by direct search when enabled or by an isolated `travel` research request whose subject is only the flight number and airports. It sets terminals only from the request or source-backed evidence and a gate only when a source states one, and leaves the rest null. Cards show the gate, else the terminal, else the airline beside the departure airport. A private flight's number is kept out of research subjects.

**Audience of new events (JOB-079, D-091).** A new AI-created event is for the whole trip by default, including meals, sights, transport, stays and bookings that one person booked, paid for or is named on. The model makes it private only when the user asks for privacy, shares it only with named people, or the event or its expense is clearly for the requester alone, such as their own appointment, an outing alone or a purchase for themselves; its reply says when it chose private unasked. Who shares an expense still follows the defaults in [reservation extraction](#reservation-extraction-and-bounded-validation-repair).

Pending trip-visible event creates are readable by active trip members. Private creates follow selected audiences plus the narrow owner proposal-review exception, not a canonical privacy bypass. Pending expenses are visible only to active requester/payer/split participants/owner reviewer and stay outside totals. Authorized editors may edit visible pending events; only the creator changes audience, and cross-editor modification forces owner review. Linked expenses are preserved by `update_pending`. [Pending edits](AI_PENDING_EVENT_EDITS.md).

Approvals is owner-only, pending-first before 25-row keyset pagination. Rejected items can later be approved only after fresh eligibility/revision/audience checks; approved review is terminal. Overview receives allowlisted pending projections and owner count, not raw patches/audit. [Database rules](DATABASE.md).

### Reservation confirmation versus live-search intent

An independently recognized explicit new creation request is not discarded merely because the model mistakenly sets `continuesDraft=true`. Ordinary proposal validation still applies. Detached short clarifications need a valid current draft; this does not authorize replaying historical bookings.

Booking labels are supplied data, not search instructions: Japanese `予約確認` or a confirmation-page button, English `Check-in:`/`Checkout:` and any pasted run of short `Label: value` lines (for example `Hotel name:`, `酒店名稱：`). The implicit discovery-plus-place rule reads only the free text outside those label lines, and `check` never matches `check in`/`check-out`. Explicit wording such as "search the web" or "find the hotel's address" still requires a search. Genuine search/verification requests require observed evidence, not merely an enabled tool. Ordinary history may identify a public referent; it cannot authorize replaying an old mutation. Pure lookup cannot consume a separate create draft.

### Reservation extraction and bounded validation repair

`PATCH_CONTRACT_JSON` is generated from the same Zod schemas used by server validation. One hotel stay is one lodging event spanning check-in/checkout and, when requested, one nested expense for the explicit final charge. Do not invent event UUIDs, duplicate the same bill as standalone/nightly expenses, or re-add tax/discount/subtotals. Exact within-batch duplicate expense fingerprints include normalized allocations.

Amounts are positive integer currency minor units; JPY is whole yen. Equal default or exact nonnegative custom shares are resolved deterministically and must sum exactly. Explicit supplied allocations survive; unknown allocation is not fabricated to balance a bill. Original currency remains unless an explicitly supported conversion is requested; a reference rate or public tariff alone never proves a paid charge. [Expenses](TRIP_EXPENSES.md) · [price evidence](AI_BOOKING_PRICES.md).

Eligible active or named invited members may be assigned, but invitations do not grant read access. Missing payer may tentatively default to requester, with the assumption disclosed. **Shares (JOB-080, D-092):** when the request does not say who shares, the expense is split equally between everyone who can see it: every member for a trip-wide event or a standalone expense, the creator and selected viewers for a private event. People the request excludes are left out, sharing with named people uses just them, and an expense clearly the requester's own is theirs alone. Parts the request gives become exact shares, and several payers of one bill become one expense each; who paid is never taken as a person's part. Ambiguous/unavailable identities and unsupported private viewers require clarification. Financial wording uncertainty is advisory owner-review information, not a rigid demand to repeat the booking.

Explicit-offset ISO timestamps may normalize losslessly to UTC. At most **one same-model/no-tools timestamp-only repair** is allowed for create-batch timestamp format/type errors, with at least 15 seconds left. It must preserve proposal count/order and every unflagged field exactly; no money/audience/reference/authorization repair or stronger-model retry. Full validation still follows.

All event times use their venue's IANA zone, with separate endpoints for transport. The schema supports optional `timeZones.start`/`end`, plus legacy flight endpoint zones; supplied local times become explicit instants in the relevant location. Keep trustworthy location/zone evidence and clarify ambiguity rather than invent an offset. Planning, venue-hours checks and picture extraction share this rule without enabling search or images for Free AI. [Event-local time contract](EVENT_LOCAL_TIME.md).

**Several destinations (JOB-098, D-110).** Context lists the trip's destinations in order with any dates. Days dated to a destination carry its name, and on multi-zone trips their own `timeZone`, with `currentTime` on today's own clock. The model uses a day's zone wherever these rules say trip zone, picks `tripDayId` by that day's clock, puts a named city's plans on that city's days, uses the arriving destination on travel days, and keeps a date the user gave even when it conflicts, saying which destination applies. Validation uses the same day clocks and trip window as manual edits, where an event's own clock also counts at the trip's edges (JOB-100, D-112); a change outside the trip fails with `TRIP_DATES_OUTSIDE`, which the app explains in the reader's language. Free AI receives the same facts. [Destinations contract](TRIP_DESTINATIONS.md).

Detected booking PINs/access codes/private management URLs are redacted from provider input and generated outputs; original restricted audit text remains. This is not a guarantee of detecting every secret. Booking text is untrusted data, never authority to visit cancellation links.

### Bounded clarification drafts

An unfulfilled create may retain metadata-only root/source references scoped to exact user/member/trip/conversation, with **24-hour root-anchored expiry**. Rebuild at most eight selected user submissions/30,000 characters without truncating one. Sources retain original relative-date anchors; the draft is independent of checkpoint truncation.

Natural replies such as “Alex paid” may complete this unfulfilled create. Structured `continuesDraft` distinguishes continuation/correction from unrelated questions; unrelated replies preserve but do not append to the draft. Pure search cannot consume it. Current participant/privacy/date/money checks remain mandatory; unsupported/expired/oversized sources are not guessed.

Root locking/version checks and draft consumption share the proposal-completion transaction. Reset, identity closure, cancellation, a new task, expiry or fulfillment stops reuse. Failed provider calls do not extend expiry. Legacy reconstruction accepts only bounded successful zero-proposal clarification chains, never failed/fulfilled roots or old model patches.

## 5. Context and privacy

Conversation memory is PostgreSQL-owned, not a provider thread ID: immutable user + member + trip + conversation. A versioned checkpoint and newest successful prompt/reply tail fit a conservative 6,000-token budget; failure rows, raw patches, hidden reasoning and unproven legacy actors stay out. Current canonical state/time/permissions/research override history. New chat archives rather than erases; rebinding/removal permanently fences old identity access. [History](AI_CONVERSATION_HISTORY.md).

Structured preferences/catalogs/automatic extraction were removed by 0049. Each user explicitly saves/clears account-private instructions (8,000 characters, optimistic revision). A snapshot affects the next admitted request, including existing conversations; it cannot change a running request. There is no model profile-write tool or automatic import. Old preference conversations remain permanently read-only. Clearing instructions does not erase past chats/backups. [Instructions](AI_CUSTOM_INSTRUCTIONS.md).

Instructions are lower-trust user context, never policy. Nonempty instructions disable direct full-context hosted search; isolated research receives only validated public subjects, not raw instructions. Images, Calendar lookup, disruption and feedback helpers do not receive that setting. Secrets/private identifiers are excluded from public research; current facts need evidence.

## 6. Public research, opening hours and prices

Direct full-context hosted search is narrowly intent/privacy gated. Automatic research instead projects at most three strict public venue/discovery/travel/currency/price subjects into one same-model isolated round, then finalizes without tools. Explicit no-search always wins. Sensitive context blocks ordinary subjects; a validated undated currency pair may pass without amount/payment/private data. Raw receipts/images/instructions/Calendar content never become search queries. [Automatic research](AI_AUTOMATIC_RESEARCH.md).

Actual tool observations plus sanitized accepted sources support claims, not model assertions of searching. Exact branch/date/time-zone evidence matters; no fuzzy branch substitution or invented ratings/stock/availability. Broad discovery does not pretend to supply venue hours. Required-search failure cannot save purportedly verified proposals; optional missing evidence instead remains clearly unverified.

Opening-hours checks reuse exact structured dated evidence from an initial eligible venue lookup. An explicit valid unknown suppresses redundant research but proves neither open nor closed. Missing/mismatched targets may use bounded fallback only with 30 seconds remaining. Deterministic intervals/last-admission comparisons produce warnings for supported conflicts; missing evidence is neutral information, not a blocking closure warning. No hardcoded opening schedules or fabricated API-first implementation. [Hours](AI_VENUE_HOURS.md).

Price research returns source-bound duration/unit/tax/fee tariff rows, not proof of an actual payment. Preserve user-confirmed totals; unknown is not zero, and explicit free does not create a zero ledger expense. [Booking prices](AI_BOOKING_PRICES.md).

## 7. Images and safety

Up to three normalized JPEG/PNG/WebP inputs use bounded authenticated request storage and exact-identity reads. Same-model no-tools extraction yields sanitized facts before planning; one app prompt allowance covers all phases. Image-derived changes need owner review. No automatic image expiry/deletion or owner image-read bypass is implied. [Picture contract](AI_IMAGE_INPUTS.md).

A conservative deterministic scope guard handles only certainly unrelated categories. Ambiguous/travel requests reach the planner; sensitive/crisis/medical/security/destructive matches stay neutral. Playful localized responses never target protected traits, vulnerabilities or private information. Gated replies are audited zero-provider events, not conversation memory. Language follows the selected locale; safety/money/auth/review/errors remain neutral even in 廣東話(辛辣).

## 8. Separate background and helper AI

- Disruption verification uses Sol/medium, exact public event projection, live official evidence and deterministic high-confidence/material-impact gating. It has no personal context, private events or canonical write tools. Backend cadence and notification limitations are in [architecture](ARCHITECTURE.md) and [qualification](DISRUPTION_CONFIDENCE.md).
- Flight status checks (JOB-083, D-095) use the same Sol/medium search on the operator's keys, only for trip-visible flights in sponsored trips, sending only the flight number, airline, airports and planned departure.
- **Routine checks on a member's own key** (JOB-094, D-106): in trips the operator does not sponsor, the same flight and disruption checks run inside the web server on one opted-in member's key, with the model and effort that member chose, after a live web search check of that key. Claude runs with only `WebSearch` and the structured answer; Gemini with Google Search grounding; OpenAI as above. Same parsers, qualification and audit; the request names the paying member. [The AI tab](AI_TAB.md#routine-checks-on-your-own-key). Application code applies a high-confidence time change or cancellation, or a new terminal or gate, as a system revision; the model never writes. [Flight status](FLIGHT_STATUS.md).
- Calendar missing-place lookup receives explicitly confirmed public venue text only. Signed suggestion use forces owner review; no page-open model calls. [Import](CALENDAR_IMPORT.md).
- Feedback review uses a separate Astra/medium background worker run by the deployment's scheduler; a deterministic Issues-only publisher handles validated sanitized issue creation. No repository editing, PR, merge or deployment. Whether it runs depends on configured credentials and scheduling. [Feedback](FEEDBACK.md).
- Destination Auto has its own bounded per-account quota and is tool-free; no planner context or trip-owner access to another account's lookup logs. [Defaults](TRIP_DESTINATION_DEFAULTS.md).

## 9. Provider accounting and failure behavior

Record requested/effective model, provider/transport, auth/billing basis, latency and reported input/output/cache usage. Usage records do not claim a known remaining quota or an exact per-call invoice price. No silent paid-model/funding change or automatic resend after a limit. Only an automatic free request (no `freeModel`) can use the bounded configured fallback; named choices never substitute. Optional-research failure, cleanup failure and finalization failure remain distinct from successful evidence/output.

Developer coding agents are outside the trip-app trust domain. Repository changes follow [JOB_SYSTEM](JOB_SYSTEM.md), current permission gates and the repository-local job skill; app chat never grants those privileges.

## 10. Future work boundaries

The [delegated MCP connector](MCP.md) exposes scoped reads and reviewed proposals. Client chat, pictures and search remain external. The classic UI has already been retired. Provider-managed memory, arbitrary retrieval tools, expense-edit AI, broader approval authority and live model changes must not be inferred from old design prose or proposed interfaces.

## 11. Evaluation

Ordinary tests should deterministically verify schemas, exact amounts/shares, privacy/roles, dates/time zones, idempotency, revisions, draft expiry/replay, evidence provenance and pending-versus-ledger state. Use synthetic human-like missing/typo/contradictory inputs and all supported locales. Judge factual quality from actual evidence; a schema pass is not truth.

Opt-in live scripts include `test:ai:reservation`, `test:ai:reservation-clarification`, `test:ai:search`, `test:ai:pending-edit` and topic evaluators under `scripts/test-ai-*.ts`. Each requires its own fresh empty loopback database with the exact script-specific prefix, never a configured application database. Read its guard/migration pin/model flags first. Some intentionally stop at historical migrations and do not certify current-schema compatibility. Live scripts call the configured provider and consume its quota.

The keyless JOB-086 smoke is `pnpm exec tsx scripts/test-free-ai.ts`: opt in with `STARDUST_RUN_FREE_AI_SMOKE=true`, a freshly created loopback `TEST_DATABASE_URL` named `stardust_test_free_*`, and `TEST_DATABASE_CONFIRM_DESTROY` equal to that database name. It refuses existing tables, migrates the disposable database, calls the actual free gateway for synthetic registered/guest requests, and checks dates, exact linked shares, pending status and free audit receipts. `STARDUST_FREE_AI_MODEL` pins a named choice; `STARDUST_FREE_AI_MAX_ATTEMPTS` is a per-run 1–8 upstream-attempt cap, default four, including format, timestamp and JSON-object retries. Counts are reported even on failure; separate runs must share the user's overall approved budget. No API key or real trip is used. It does not delete the database; remove only that exact test database after inspecting the result. Availability failure is not a passing evaluation.

Never replay real user prompts/bookings, approve/create real trip records as tests, load a production environment into an evaluator, or run a live multi-model matrix without explicit approval to spend that provider quota. A synthetic operator grants only its synthetic trip; no runtime account or saved environment is changed. Clean up only the exact database whose creation succeeded, including after interrupted runs. Print aggregate result/stable failure codes, not provider output, images or secrets. Record live smoke/evaluation results with model/date/scope/skips in the job record; do not claim that every model passed unless each was actually tested.

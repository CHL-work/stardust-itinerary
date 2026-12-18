# The AI tab: usage, routine checks, effort, keys and instructions

The [personal AI tab](WORKSPACE.md#personal-ai) uses this visual layout with a separate account history and preview-before-save workflow. The trip settings and checks below are trip-scoped.

[Calendar duplicate checks](WORKSPACE.md#import) are separate from conversations. Metered review calls contribute to usage, not chat history.

The AI tab collects everything about a person's AI use on one page (JOB-093, JOB-094, JOB-096, [D-105](DECISIONS.md), [D-106](DECISIONS.md), [D-108](DECISIONS.md)). Every section is a native disclosure that collapses, and the browser remembers which sections are open (`stardust.ai-tab.sections` in local storage; no trip or account data).

| Section | Open at first | What it holds |
| --- | --- | --- |
| Usage | no | 30 days of tokens by service, the estimated cost on your keys, and tables by service and by model. Loads when opened. |
| Routine checks | no | On or off, the model and effort for automatic checks, and a "?" with what the checks do. The header says **Checking…** while a key is being tested. |
| Connected AI apps · MCP | no | Google-bound members: copy the [connection URL](MCP.md), inspect trips and grants, disconnect an app. External chat is not billed or metered here. |
| API keys | no | The [account-owned keys](AI_KEYS.md) editor, moved from Settings. |
| AI instructions | no | The [personal instructions](AI_CUSTOM_INSTRUCTIONS.md) editor, moved from Settings. Leaving the AI tab with unsaved text asks first. |
| Conversations | yes | The chat, then [past conversations](AI_CONVERSATION_HISTORY.md) under it: the selected conversation, the composer and the chat effort picker for requests on your own key, then the list. Choosing a past conversation scrolls up to it. |

Settings keeps trip-level AI controls for owners under Advanced: AI access (trip model, shared-key model, member limit) and the trip's AI log.

## Remembered model and free choices

Settings → **AI model choices** has a self-only **Show free models** switch (JOB-103). Free models are hidden by default once the account has a validated, decryptable provider key; without one they remain visible. The switch does not grant access, change funding or enable free AI on an instance where it is off. Key validation proves access to the provider's validation operation, not every model or remaining quota. Removing a key or losing access to its encrypted value restores the free choices.

The last selected chat model is saved to the account, including a specifically named free model, and shared by the full and quick composers across trips and sign-ins. Retired model IDs normalize through the registry. A missing paid key or explicitly hidden free choice causes the composer to display an eligible default before submission. An unavailable named free model stays selected and blocks sending until the user chooses another; a missing, failed or loading catalog never converts that selection into a paid request. There is no remembered-choice browser storage or cross-account inheritance.

`GET`/`PATCH /api/trips/{tripId}/ai/model-preferences` recheck the current exact account/session/membership around external key-store reads. Migration 0072 adds `show_free_models`, `last_chat_model`, `last_free_model` and an independent `picker_revision` to `account_ai_preferences`. Picker writes change only these fields, so routine-check revisions and chat effort cannot be overwritten by model selection. Rapid browser selections are serialized; stale revisions reload rather than replay. Existing builds safely ignore these additive columns.

## Usage and estimated cost

`GET /api/trips/{tripId}/ai/usage` returns the signed-in account's last 30 UTC days (`src/lib/ai/usage-summary.ts`):
- requests the account made, with any funding;
- requests members made on a key it shares with them;
- routine checks its own key paid for (system requests that name the paying member);
- create-trip destination lookups it made.

| Service | Request features |
| --- | --- |
| Chat | `planning`, `off_topic`, `policy_denial` |
| Routine checks | `flight_status`, `disruption_monitor` |
| Trip setup | destination lookups (`account_ai_lookups`) |
| Other | anything else, such as Calendar place search |

Tokens are input plus output; Anthropic cache reads are added because Anthropic reports them apart from input. Only requests the account's own keys paid for carry a cost. Free models, a key someone shares with you and the site's own AI show tokens and "—".

Costs come from `src/lib/ai/model-prices.ts`: standard input, cached-input and output prices per million tokens, dated windows where a provider announced a change, and retained prices for retired models. See the [active and historical rates](../src/lib/ai/model-prices.ts) and [dated evidence](SOURCES.md). Search fees are OpenAI and Anthropic $10 per thousand searches and Google $14 per thousand grounded requests, ignoring free allowances. The figure is an estimate: the provider's bill is final. Search counts are recorded from migration 0068 on (`ai_requests.web_search_count`), so earlier requests show token costs only.

The chart is a hand-written SVG: 30 stacked daily bars in four validated categorical colors (separately stepped for dark mode), a legend, a tap or hover readout, and the two tables as its accessible equivalent.

## Routine checks on your own key

Routine checks are the [flight status checks](FLIGHT_STATUS.md) and the [disruption monitor](DISRUPTION_CONFIDENCE.md). The operator's keys pay for them only in operator-sponsored trips, from the background worker. In every other trip, a member whose routine checks are on pays with their own key.

**The web search check.** Checks run only on a key that passed one live web search with the chosen model and effort (a tiny "today's UTC date" question costing one search and a few hundred tokens). It passes only when the model really searched and answered with today's date. An organization that disabled web search, a key without access to the model, or a refused key leaves checks off with a brief reason. The check is rate limited (10 an hour per account; guests 3 a day). A key saved again later must pass again before it pays (`account_ai_preferences.routine_verified_at` must not precede the key's `updated_at`). Without a key, the section shows one line saying a saved key turns checks on.

**On by themselves (JOB-096, D-108).** Saving a key starts that check by itself, and checks turn on when it passes, so nobody has to find the switch. The rules (`src/lib/ai/routine-auto-check.ts`):
- A newly saved key is tested with its provider's default model at medium effort. When checks already run on another key, a new key changes nothing.
- A key saved again while checks run on it is tested again with the chosen model and effort.
- Each key, as saved, is tested once: a failed key shows its reason and is not retried until it is saved again. Only the most recently saved key is ever tried by itself.
- Turning checks off is remembered (`routine_opted_out`): later keys leave them off until the member turns them on again.
- Removing the key checks run on stops them. If another key is saved, the most recently saved one is tested, and checks continue on it only if it passes.

The key save (`PUT /api/trips/{tripId}/ai/keys`) claims the check and runs it after responding, with `routineCheck: "running"` in its reply, so saving stays fast. For a key saved before this change, the AI tab finds the check due and starts it with `POST /api/trips/{tripId}/ai/preferences`. While a check runs, the tab reads `GET` every few seconds. The claim locks the account's preferences row, so two web servers never test one key twice; a claim that never finishes, for example across a restart, is due again after three minutes. Automatic checks count toward the same rate limit.

**Defaults.** Each provider's most capable searching model at medium effort: `gpt-6.3-astra` (OpenAI), `claude-opus-5-5` (Anthropic) and `gemini-4-carbon` (Google, with a Gemini API or Vertex AI key). A model the member already chose for the same provider is kept after retired-model mapping. Migration 0073 maps retired Google models but pauses their routine checks until the replacement passes a fresh search on the same key; historical verification remains truthful and an explicit opt-out stays off. Runtime reads apply the same rule if an old pod saves a retired selection during rollout: it remains inactive until a fresh replacement check, never switching to another provider merely because its key is newer. The member may pick any model of a provider they hold a key for, and low, medium or high effort. These cost more per check than JOB-094's low-cost defaults; the Usage section shows the estimate.

**What runs.** With `ROUTINE_CHECKS_ENABLED=true` (on in the public web overlay and in Compose), each web server process starts a loop from `src/instrumentation.ts` that wakes every five minutes and runs a small batch: at most 4 flight checks and 2 trips of disruption checks, finishing within four minutes. Database claims (a flight slot row, the per-trip disruption lock) stop two replicas from checking the same thing twice. Logs carry counts only.

**Who pays.** For each unsponsored trip, one payer: an active member whose account is not suspended, whose routine checks are on, whose saved key matches the model's provider and passed the check. Owners come first, then whoever turned checks on earliest. The trip's own background switch governs only the operator's checks; the member's own setting replaces it. Checks cover the trip's trip-visible events exactly as before: private, pending, cancelled and completed events are never looked up, and prompts carry only public facts.

**Why the web server.** Users' keys are sealed so that only the web server's identity can decrypt them ([key storage](AI_KEYS.md)). The background worker keeps no access to users' keys or KMS; member-funded checks therefore run inside the web server, which decrypts a key in memory per check, exactly as for a chat request.

**Records.** A member-funded check is a system request (`initiator_kind = 'system'`, no actor) with `credential_source = 'own'`, `credential_member_id` naming the paying member, the chosen provider, transport and model, and `web_search_count`. Its effort and funding are in the `request.started` event. Updates, warnings, audit and Calendar staleness behave exactly as for operator-funded checks. Routine checks do not count toward the own-key daily request cap.

**Providers.** OpenAI runs through the locked-down Codex SDK with live web search; Claude through the Agent SDK with only `WebSearch` and the structured answer allowed by a pre-tool gate that refuses any query naming a private identifier; Gemini through `generateContent` with Google Search grounding and `thinkingLevel`. Every answer goes through the same parsers and qualification rules (`src/lib/ai/routine-check-provider.ts`).

## Effort

`account_ai_preferences.chat_effort` (Default, Low, Medium, High) applies to the main chat request when the requester pays: their own key, or the operator's own requests. Default keeps each model's tuned registry effort (`low` for Sol and every Claude model, `medium` for Astra and Gemini 4, and the provider default for Flash-Lite). Shared-key, sponsored and free requests keep their defaults. OpenAI receives `modelReasoningEffort`, Claude `effort` and Gemini `thinkingConfig.thinkingLevel`; every registered paid model accepts the three levels ([sources](SOURCES.md#november-29-2026-model-refresh-and-codex-transport)).

`GET`/`PATCH /api/trips/{tripId}/ai/preferences` read and save chat effort and routine settings with a revision check, and `POST` starts a due automatic check. Changes are audited without keys (`ai_preferences`, shown in Activity as a system change; an automatic turn-on carries `automatic: true`).

## Trip setup on your key or a free model

The create-trip destination lookup ([destination defaults](TRIP_DESTINATION_DEFAULTS.md)) runs on:
1. the operator's pinned Codex Sol, for the platform operator;
2. otherwise the requester's own key, first of OpenAI, Anthropic and Google, with that provider's lightest supported model at low effort (`gpt-6.2-sol`, `claude-haiku-5-5`, `gemini-3.5-flash-lite`); the requester pays, so only the hourly throttle applies;
3. otherwise a free model when free AI is on, tried in the automatic order (Reflection Beam, ERNIE 5.5 Flash, then Particle-1 since D-111), within the account's ten lookups a day and 200 free lookups a day per instance;
4. otherwise, on instances without free AI, the earlier operator-funded creator lookup.

Every path is tool-free and returns the same validated JSON; `account_ai_lookups` records the model, provider, transport and `credential_source`.

Sol is the least expensive registered GPT choice. Changing a model never changes the payer or grants quota.

## Limits

- Estimates use published standard prices, not negotiated rates, batch or priority pricing, long-prompt surcharges or free allowances.
- Routine checks cost the paying member's tokens and searches, and they start once a key is saved; a busy trip can run several checks an hour on its departure day. Members can turn checks off at any time, and that choice is kept.
- There are still no closed-app notifications; warnings appear on events and as optional open-page notifications ([notifications](COMMUNICATIONS.md)).
- Free models cannot search, so they never run routine checks.

## Compatibility and rollback

Migration 0068 is additive: a new `account_ai_preferences` table, nullable `credential_member_id` and `web_search_count` columns on `ai_requests`, and relaxed model/provider checks plus `credential_source` on `account_ai_lookups`. Migration 0069 adds `routine_opted_out` and the latest automatic check (`routine_check_model`, `routine_check_at`, `routine_check_result`) to `account_ai_preferences`. Older builds ignore them. Rolling back the code stops member-funded checks and the new tab; recorded rows stay valid. To stop member-funded checks without a rollback, set `ROUTINE_CHECKS_ENABLED=false` on the web server: saved keys are still tested and checks still show as on, but none run.

Migration 0071 maps saved GPT selections and routine model/verification fields to 6.2 without rewriting usage history. Before rolling back to code without those models, follow the [database compatibility checkpoint](DATABASE.md#compatibility-checkpoints).

Migrations 0072 and 0073 add account picker preferences and map current Google selections without rewriting request history. Older code ignores picker columns, but a rollback without Gemini 4 support needs compatible model mappings and paused routine checks; follow the same database checkpoint.

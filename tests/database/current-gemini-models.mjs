import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { migrate } from "../../scripts/db/migration-lib.mjs";
import { routineAutoCandidate, routineIsActive } from "../../src/lib/ai/routine-auto-check.ts";
import { saveAiCredential } from "../../src/lib/ai/credentials.ts";
import { claimRoutineAutoCheck, getAiPreferences, runRoutineAutoCheck, saveAiPreferences } from "../../src/lib/ai/preferences.ts";
import { insertSession, verifySession } from "../../src/lib/auth/repository.ts";
import { loadRoutinePayer } from "../../src/lib/routine-checks/funding.ts";

/** Synthetic upgrade fixtures only; never run against a database containing real trips. */
export async function testCurrentGeminiModels(pool, connectionString) {
  const migration = "0073_current_gemini_models.sql";
  const currentHead = (await pool.query("SELECT max(name) AS head FROM app_schema_migrations")).rows[0].head;
  assert.match(currentHead, /^0072_/u, "the Google upgrade test starts immediately after picker migration 0072");
  const replacements = [
    ["gemini-4-argon", "gemini-4-carbon", false],
    ["gemini-3.8-flash", "gemini-4-hydrogen", false],
    ["gemini-4-argon", "gemini-4-carbon", true],
    ["gemini-3.5-flash-lite", "gemini-3.5-flash-lite", false],
    ["claude-opus-5-5", "claude-opus-5-5", false],
    ["gpt-6.2-sol", "gpt-6.2-sol", false],
  ];
  const records = [];
  for (const [oldModel, model, optedOut] of replacements) {
    const userId = randomUUID(), tripId = randomUUID(), memberId = randomUUID(), requestId = randomUUID(), lookupId = randomUUID();
    await pool.query("INSERT INTO app_users(id,display_name) VALUES($1,'Synthetic model-refresh owner')", [userId]);
    await pool.query(`INSERT INTO trips(id,owner_user_id,name,time_zone,default_currency,starts_on,ends_on)
      VALUES($1,$2,'Synthetic model-refresh trip','Asia/Tokyo','JPY','2031-04-01','2031-04-02')`, [tripId, userId]);
    await pool.query(`INSERT INTO trip_members(trip_id,id,user_id,display_name,role,status)
      VALUES($1,$2,$3,'Synthetic model-refresh owner','owner','active')`, [tripId, memberId, userId]);
    await pool.query(`INSERT INTO trip_ai_settings(trip_id,owner_default_model,updated_by_member_id)
      VALUES($1,$2,$3)`, [tripId, oldModel, memberId]);
    await pool.query(`INSERT INTO account_ai_preferences(user_id,chat_effort,routine_enabled,routine_model,routine_effort,
      routine_verified_model,routine_verified_at,routine_enabled_at,routine_opted_out,routine_check_model,routine_check_at,
      routine_check_result,last_chat_model,picker_revision)
      VALUES($1,'low',$3,$2,'high',$2,CURRENT_TIMESTAMP,CURRENT_TIMESTAMP,$4,$2,CURRENT_TIMESTAMP,'ok',$2,3)`,
    [userId, oldModel, !optedOut, optedOut]);
    await pool.query(`INSERT INTO ai_requests(trip_id,id,actor_member_id,actor_user_id,actor_role,prompt_text,
      requested_model,effective_model,status,completed_at)
      VALUES($1,$2,$3,$4,'owner','Synthetic historical prompt',$5,$5,'succeeded',CURRENT_TIMESTAMP)`,
    [tripId, requestId, memberId, userId, oldModel]);
    await pool.query(`INSERT INTO account_ai_lookups(id,user_id,client_request_id,request_payload_hash,input_hash,
      destination_text,display_locale,prompt_version,entitlement,requested_model,effective_model,status,error_code,completed_at)
      VALUES($1,$2,$3,$4,$4,'Synthetic destination','en',1,'trip_creator',$5,$5,'failed','PROVIDER_UNAVAILABLE',CURRENT_TIMESTAMP)`,
    [lookupId, userId, randomUUID(), Buffer.alloc(32, 9), oldModel]);
    records.push({ userId, tripId, memberId, requestId, lookupId, oldModel, model, optedOut });
  }
  const before = new Map((await pool.query("SELECT * FROM account_ai_preferences WHERE user_id=ANY($1::uuid[])",
    [records.map(row => row.userId)])).rows.map(row => [row.user_id, row]));
  const history = async () => ({
    requests: (await pool.query("SELECT to_jsonb(r) AS row FROM ai_requests r WHERE id=ANY($1::uuid[]) ORDER BY id", [records.map(row => row.requestId)])).rows,
    lookups: (await pool.query("SELECT to_jsonb(r) AS row FROM account_ai_lookups r WHERE id=ANY($1::uuid[]) ORDER BY id", [records.map(row => row.lookupId)])).rows,
  });
  const oldHistory = await history();
  assert.deepEqual(await migrate({ connectionString, through: migration }), [migration]);
  assert.deepEqual(await migrate({ connectionString, through: migration }), []);
  assert.deepEqual(await history(), oldHistory, "never rewrite the model in historical usage or lookup records");
  for (const record of records) {
    assert.equal((await pool.query("SELECT owner_default_model FROM trip_ai_settings WHERE trip_id=$1", [record.tripId])).rows[0].owner_default_model, record.model);
    const row = (await pool.query("SELECT * FROM account_ai_preferences WHERE user_id=$1", [record.userId])).rows[0];
    const expected = { ...before.get(record.userId) };
    if (record.model !== record.oldModel) {
      Object.assign(expected, { routine_model: record.model, routine_enabled: false, routine_check_model: null,
        routine_check_at: null, routine_check_result: null, revision: expected.revision + 1, updated_at: row.updated_at,
        last_chat_model: record.model, picker_revision: expected.picker_revision + 1 });
      const keys = new Map([["google", new Date(0)], ["openai", new Date(1)]]);
      assert.equal(routineIsActive(row, keys), false, "a replacement has not passed its own web-search check");
      assert.equal(routineAutoCandidate(row, keys, new Date()), record.optedOut ? null : record.model,
        "recheck the same provider despite a newer unrelated key, unless explicitly opted out");
    }
    assert.deepEqual(row, expected, "only current selections, pending verification and independent revisions change");
  }

  // A still-serving old pod can write a retired selection after migration. Reads and replacement
  // checks must recover without another migration or falsely accepting historical verification.
  const previousKey = process.env.CREDENTIAL_ENCRYPTION_KEY;
  process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  try {
    const config = { authSecret: "synthetic-model-upgrade-secret-only", tripGraceDays: 2,
      appBaseUrl: new URL("http://localhost:3100"), databaseUrl: connectionString };
    for (const record of records.filter(record => record.model !== record.oldModel)) {
      await pool.query("INSERT INTO oidc_identities(issuer,subject,user_id) VALUES('https://accounts.google.com',$1,$2)",
        [`synthetic-upgrade-${randomUUID()}`, record.userId]);
      const client = await pool.connect();
      let session;
      try {
        const grant = await insertSession(client, config, { tripId: record.tripId, memberId: record.memberId, userId: record.userId,
          role: "owner", absoluteExpiresAt: new Date(Date.now() + 86_400_000), userAgent: null });
        session = await verifySession(pool, config, grant.rawToken);
      } finally { client.release(); }
      assert.ok(session);
      await saveAiCredential(pool, session, record.tripId,
        { provider: "google", apiKey: "synthetic-google-model-upgrade-key-only" }, async () => true);
      await saveAiCredential(pool, session, record.tripId,
        { provider: "openai", apiKey: "sk-synthetic-model-upgrade-key-only-0001" }, async () => true);
      await pool.query(`UPDATE user_ai_credentials SET updated_at = CURRENT_TIMESTAMP -
        CASE WHEN provider='google' THEN interval '2 minutes' ELSE interval '1 minute' END WHERE user_id=$1`, [record.userId]);
      await pool.query(`UPDATE account_ai_preferences SET routine_model=$2, routine_enabled=$3, routine_verified_model=$2,
        routine_verified_at=CURRENT_TIMESTAMP, routine_check_model=$2, routine_check_at=CURRENT_TIMESTAMP,
        routine_check_result='ok', revision=revision+1 WHERE user_id=$1`, [record.userId, record.oldModel, !record.optedOut]);
      let preferences = await getAiPreferences(pool, session, record.tripId);
      assert.equal(preferences.routine.model, record.model);
      assert.equal(preferences.routine.active, false);
      assert.equal(await loadRoutinePayer(pool, record.tripId), null, "old-model verification cannot fund a replacement");
      if (record.optedOut) {
        assert.equal(await claimRoutineAutoCheck(pool, session, record.tripId), null);
        assert.equal(preferences.routine.autoCheck, null);
        continue;
      }
      assert.deepEqual(preferences.routine.autoCheck, { state: "due", model: record.model, reason: null });
      if (record.oldModel === "gemini-4-argon") {
        preferences = await saveAiPreferences(pool, session, record.tripId,
          { expectedRevision: preferences.revision, chatEffort: "medium" },
          { verify: async () => { throw new Error("Chat effort must not call a provider"); } });
        assert.equal(preferences.routine.enabled, false, "chat-only normalization pauses rather than forging a passing check");
        assert.equal(preferences.routine.optedOut, false);
      }
      const evidenceBeforeCheck = (await pool.query("SELECT routine_verified_model FROM account_ai_preferences WHERE user_id=$1", [record.userId])).rows[0];
      assert.equal(evidenceBeforeCheck.routine_verified_model, record.oldModel);
      const claims = (await Promise.all([claimRoutineAutoCheck(pool, session, record.tripId), claimRoutineAutoCheck(pool, session, record.tripId)])).filter(Boolean);
      assert.equal(claims.length, 1, "concurrent new pods claim one replacement check");
      assert.equal(claims[0].model, record.model, "keep Google despite a newer unrelated OpenAI key");
      assert.equal(await loadRoutinePayer(pool, record.tripId), null);
      assert.equal(await runRoutineAutoCheck(pool, session, record.tripId, claims[0], {
        verify: async input => { assert.equal(input.model, record.model); return { ok: true }; },
      }), "enabled");
      assert.equal((await getAiPreferences(pool, session, record.tripId)).routine.active, true);
      assert.equal((await loadRoutinePayer(pool, record.tripId)).model, record.model);
      assert.equal(await claimRoutineAutoCheck(pool, session, record.tripId), null);
    }
    assert.deepEqual(await history(), oldHistory, "rollout recovery preserves historical request and lookup models");
  } finally {
    if (previousKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY;
    else process.env.CREDENTIAL_ENCRYPTION_KEY = previousKey;
  }
}

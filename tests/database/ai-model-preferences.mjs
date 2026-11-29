import assert from "node:assert/strict";
import { randomBytes, randomUUID } from "node:crypto";
import { migrate } from "../../scripts/db/migration-lib.mjs";
import { deleteAiCredential, saveAiCredential } from "../../src/lib/ai/credentials.ts";
import { getAiModelPreferences, saveAiModelPreferences } from "../../src/lib/ai/model-preferences.ts";
import { AppConflictError, AppForbiddenError, AppInvalidInputError } from "../../src/lib/app/repository.ts";
import { insertSession, verifySession } from "../../src/lib/auth/repository.ts";

/** All records and keys are synthetic; provider/key checks never leave the test process. */
export async function testAiModelPreferences(pool, connectionString) {
  assert.deepEqual(await migrate({ connectionString, through: "0072_ai_model_preferences.sql" }), ["0072_ai_model_preferences.sql"]);
  const oldKey = process.env.CREDENTIAL_ENCRYPTION_KEY, oldFree = process.env.FREE_AI_ENABLED;
  process.env.CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("base64");
  process.env.FREE_AI_ENABLED = "true";
  try {
    const tripId = randomUUID();
    const config = { authSecret: "synthetic-picker-checks-secret-only", tripGraceDays: 2,
      appBaseUrl: new URL("http://localhost:3100"), databaseUrl: connectionString };
    async function person(name, role) {
      const userId = randomUUID(), memberId = randomUUID();
      await pool.query("INSERT INTO app_users(id,display_name) VALUES($1,$2)", [userId, name]);
      await pool.query("INSERT INTO oidc_identities(issuer,subject,user_id,email_hint) VALUES('https://accounts.google.com',$1,$2,$3)",
        [`synthetic-${randomUUID()}`, userId, `${memberId}@example.test`]);
      if (role === "owner") await pool.query(`INSERT INTO trips(id,owner_user_id,name,time_zone,default_currency,starts_on,ends_on)
        VALUES($1,$2,'Synthetic picker trip','UTC','USD','2031-05-01','2031-05-03')`, [tripId, userId]);
      await pool.query("INSERT INTO trip_members(trip_id,id,user_id,display_name,role,status) VALUES($1,$2,$3,$4,$5,'active')",
        [tripId, memberId, userId, name, role]);
      if (role === "owner") await pool.query("INSERT INTO trip_ai_settings(trip_id,updated_by_member_id) VALUES($1,$2)", [tripId, memberId]);
      const client = await pool.connect();
      try {
        const grant = await insertSession(client, config, { tripId, memberId, userId, role,
          absoluteExpiresAt: new Date(Date.now() + 86_400_000), userAgent: null });
        return await verifySession(pool, config, grant.rawToken);
      } finally { client.release(); }
    }
    const owner = await person("Synthetic picker owner", "owner"), member = await person("Synthetic picker member", "editor");
    const defaults = { showFreeModels: false, lastModelChoice: null, usableProviders: [], revision: 0 };
    assert.deepEqual(await getAiModelPreferences(pool, owner, tripId), defaults);
    const free = "free:reflection/beam-free";
    const deps = { freeCatalog: async () => ({ models: [{ id: "reflection/beam-free" }] }) };
    const freeSaved = await saveAiModelPreferences(pool, owner, tripId, { expectedRevision: 0, modelChoice: free }, deps);
    assert.equal(freeSaved.lastModelChoice, free);
    assert.deepEqual(await getAiModelPreferences(pool, member, tripId), defaults);
    await assert.rejects(getAiModelPreferences(pool, owner, randomUUID()), AppForbiddenError);
    await assert.rejects(saveAiModelPreferences(pool, member, tripId, { expectedRevision: 0, modelChoice: "gpt-6.2-sol" }), AppInvalidInputError);
    await assert.rejects(saveAiModelPreferences(pool, owner, tripId, { expectedRevision: freeSaved.revision, modelChoice: "free:synthetic/missing" }, deps), AppInvalidInputError);

    await saveAiCredential(pool, owner, tripId, { provider: "openai", apiKey: "synthetic-picker-key-no-provider-access" }, async () => true);
    assert.deepEqual((await getAiModelPreferences(pool, owner, tripId)).usableProviders, ["openai"]);
    assert.deepEqual((await getAiModelPreferences(pool, owner, tripId, { usable: async () => false })).usableProviders, []);
    await assert.rejects(saveAiModelPreferences(pool, owner, tripId, { expectedRevision: freeSaved.revision, modelChoice: free }, deps), AppInvalidInputError);

    await pool.query("UPDATE account_ai_preferences SET chat_effort='high', routine_effort='low', routine_opted_out=true, revision=9 WHERE user_id=$1", [owner.userId]);
    const choice = await saveAiModelPreferences(pool, owner, tripId, { expectedRevision: freeSaved.revision, modelChoice: "gpt-6-astra" });
    assert.equal(choice.lastModelChoice, "gpt-6.2-astra");
    assert.deepEqual((await pool.query("SELECT chat_effort,routine_effort,routine_opted_out,revision FROM account_ai_preferences WHERE user_id=$1", [owner.userId])).rows[0],
      { chat_effort: "high", routine_effort: "low", routine_opted_out: true, revision: 9 });
    const show = await saveAiModelPreferences(pool, owner, tripId, { expectedRevision: choice.revision, showFreeModels: true });
    const restoredFree = await saveAiModelPreferences(pool, owner, tripId, { expectedRevision: show.revision, modelChoice: free }, deps);
    assert.equal(restoredFree.lastModelChoice, free);
    await assert.rejects(saveAiModelPreferences(pool, owner, tripId, { expectedRevision: show.revision, showFreeModels: false }), AppConflictError);
    const independentRoutine = await pool.query("UPDATE account_ai_preferences SET revision=revision+1 WHERE user_id=$1 RETURNING revision", [owner.userId]);
    assert.equal(independentRoutine.rows[0].revision, 10);
    const hidden = await saveAiModelPreferences(pool, owner, tripId, { expectedRevision: restoredFree.revision, showFreeModels: false });
    assert.equal(hidden.lastModelChoice, free, "hiding keeps the account's remembered model without running it");
    const noOp = await saveAiModelPreferences(pool, owner, tripId, { expectedRevision: hidden.revision, showFreeModels: false });
    assert.equal(noOp.revision, hidden.revision);

    await deleteAiCredential(pool, owner, tripId, "openai");
    const removed = await getAiModelPreferences(pool, owner, tripId);
    assert.deepEqual(removed.usableProviders, []);
    assert.equal((await saveAiModelPreferences(pool, owner, tripId, { expectedRevision: removed.revision, modelChoice: free }, deps)).lastModelChoice, free);
    await pool.query("UPDATE app_users SET suspended_at=CURRENT_TIMESTAMP WHERE id=$1", [member.userId]);
    await assert.rejects(getAiModelPreferences(pool, member, tripId), AppForbiddenError);
    // Expiry is checked after lock waits, not against the transaction's earlier start time.
    const blocker = await pool.connect();
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM trips WHERE id=$1 FOR UPDATE", [tripId]);
      await pool.query("UPDATE auth_sessions SET expires_at=clock_timestamp()+interval '150 milliseconds' WHERE id=$1", [owner.sessionId]);
      const expiredWhileWaiting = assert.rejects(getAiModelPreferences(pool, owner, tripId), AppForbiddenError);
      await blocker.query("SELECT pg_sleep(0.3)");
      await blocker.query("COMMIT");
      await expiredWhileWaiting;
    } finally { await blocker.query("ROLLBACK"); blocker.release(); }
    await pool.query("UPDATE auth_sessions SET revoked_at=CURRENT_TIMESTAMP, revoke_reason='synthetic_picker_test' WHERE id=$1", [owner.sessionId]);
    await assert.rejects(saveAiModelPreferences(pool, owner, tripId, { expectedRevision: removed.revision, showFreeModels: true }), AppForbiddenError);
  } finally {
    if (oldKey === undefined) delete process.env.CREDENTIAL_ENCRYPTION_KEY; else process.env.CREDENTIAL_ENCRYPTION_KEY = oldKey;
    if (oldFree === undefined) delete process.env.FREE_AI_ENABLED; else process.env.FREE_AI_ENABLED = oldFree;
  }
}

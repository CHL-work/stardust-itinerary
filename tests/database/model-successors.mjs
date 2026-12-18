import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { migrate } from "../../scripts/db/migration-lib.mjs";

const upgrades = [
  ["0074_model_successor.sql","gpt-6.2-astra","gpt-6.3-astra"],
  ["0075_model_successor.sql","claude-fable-5-1","claude-fable-5-2"],
  ["0076_mcp.sql"],
  ["0077_workspace_access.sql"],
  ["0078_personal_events.sql"],
  ["0079_workspace_calendar.sql"],
  ["0080_planner_ai.sql"],
  ["0081_planner_home.sql"],
];

export async function testModelSuccessors(pool, connectionString) {
  for (const [migration, previous, next] of upgrades) {
    if (!previous && !next) {
      assert.deepEqual(await migrate({ connectionString, through: migration }), [migration]);
      continue;
    }
    const user = randomUUID(), trip = randomUUID(), member = randomUUID();
    await pool.query("INSERT INTO app_users(id,display_name) VALUES($1,'Synthetic model owner')", [user]);
    await pool.query("INSERT INTO trips(id,owner_user_id,name,time_zone,default_currency,starts_on,ends_on) " +
      "VALUES($1,$2,'Synthetic model trip','UTC','USD','2031-03-01','2031-03-02')", [trip, user]);
    await pool.query("INSERT INTO trip_members(trip_id,id,user_id,display_name,role,status) " +
      "VALUES($1,$2,$3,'Synthetic model owner','owner','active')", [trip, member, user]);
    await pool.query("INSERT INTO trip_ai_settings(trip_id,owner_default_model,updated_by_member_id) VALUES($1,$2,$3)",
      [trip, previous, member]);
    await pool.query("INSERT INTO account_ai_preferences(user_id,routine_model,routine_enabled,routine_verified_model," +
      "routine_verified_at,routine_enabled_at,routine_check_model,routine_check_at,last_chat_model,revision,picker_revision) " +
      "VALUES($1,$2,true,$2,now(),now(),$2,now(),$2,3,5)", [user, previous]);
    assert.deepEqual(await migrate({ connectionString, through: migration }), [migration]);
    assert.deepEqual(await migrate({ connectionString, through: migration }), []);
    const prefs = (await pool.query("SELECT routine_model, routine_enabled, routine_verified_model, routine_check_model, " +
      "last_chat_model, revision, picker_revision FROM account_ai_preferences WHERE user_id=$1", [user])).rows[0];
    assert.deepEqual(prefs, { routine_model: next, routine_enabled: false, routine_verified_model: previous,
      routine_check_model: null, last_chat_model: next, revision: 4, picker_revision: 6 });
    const settings = (await pool.query("SELECT owner_default_model,member_model FROM trip_ai_settings WHERE trip_id=$1", [trip])).rows[0];
    assert.equal(settings.owner_default_model, next);
    if (next.endsWith("-sol")) assert.equal(settings.member_model, next);
  }
}

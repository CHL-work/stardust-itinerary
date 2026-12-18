import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { transaction } from "../../src/lib/mcp/common.ts";
import { readAgenda } from "../../src/lib/workspace/agenda.ts";
import { changeHome, readHome } from "../../src/lib/workspace/home.ts";

export async function testPlannerHome(pool) {
  const actor = {userId:randomUUID(),issuer:"https://accounts.google.com",subject:randomUUID(),
    email:randomUUID()+"@example.test",pilot:true};
  const get = (a=actor) => transaction(pool, db => readHome(db,a));
  const set = (address,revision,a=actor) => transaction(pool, db => changeHome(db,a,{action:"home",address,revision}));
  await pool.query("INSERT INTO app_users(id,display_name) VALUES ($1,'Test planner')",[actor.userId]);
  await pool.query("INSERT INTO oidc_identities(user_id,issuer,subject,email_hint) VALUES ($1,$2,$3,$4)",
    [actor.userId,actor.issuer,actor.subject,actor.email]);
  await assert.rejects(get());
  await assert.rejects(set("Denied",0));
  await pool.query("INSERT INTO workspace_pilots(user_id,issuer,subject) VALUES ($1,$2,$3)",
    [actor.userId,actor.issuer,actor.subject]);
  assert.deepEqual(await get(),{address:null,revision:0});
  await assert.rejects(set("  ",0));
  const results = await Promise.allSettled([set(" Example street ",0),set("Example street",0)]);
  assert.equal(results.filter(r=>r.status==="fulfilled").length,1);
  assert.deepEqual(await get(),{address:"Example street",revision:1});
  await assert.rejects(get({...actor,pilot:false}));
  await assert.rejects(set("Other",1,{...actor,subject:randomUUID()}));
  const base = await transaction(pool,db=>readAgenda(db,actor,{from:"2031-01-01",to:"2031-02-01",zone:"UTC"}));
  assert(!JSON.stringify(base).includes("Example street"));
  assert.deepEqual(await set(null,1),{address:null,revision:2});
  await assert.rejects(set("Stale",1));
  assert.equal((await get()).address,null);
}

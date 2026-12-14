import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { getAppOverview } from "../../src/lib/app/repository.ts";
import { insertSession, verifySession } from "../../src/lib/auth/repository.ts";
import { transaction } from "../../src/lib/mcp/common.ts";
import { readAgenda } from "../../src/lib/workspace/agenda.ts";
import { changeEvent } from "../../src/lib/workspace/events.ts";
import { workspaceAccess } from "../../src/lib/workspace/auth.ts";

export async function testWorkspace(pool) {
  const origin = new URL("https://planner.example");
  const march = { from: "2031-03-01", to: "2031-03-31", zone: "America/Chicago" };
  const post = (actor, action) => transaction(pool, db => changeEvent(db, actor, action, origin));
  const read = (actor, query = {}) => transaction(pool, db => readAgenda(db, actor, { ...march, ...query }));
  async function signup(name, pilot = false, email = randomUUID() + "@example.test") {
    const actor = { userId: randomUUID(), issuer: "https://accounts.google.com", subject: randomUUID(),
      email, pilot };
    await pool.query("INSERT INTO app_users(id,display_name) VALUES ($1,$2)", [actor.userId, name]);
    await pool.query("INSERT INTO oidc_identities(issuer,subject,user_id,email_hint) VALUES ($1,$2,$3,$4)",
      [actor.issuer, actor.subject, actor.userId, actor.email]);
    if (pilot) await pool.query("INSERT INTO workspace_pilots(user_id,issuer,subject) VALUES ($1,$2,$3)",
      [actor.userId, actor.issuer, actor.subject]);
    return actor;
  }

  const owner = await signup("Pilot", true), recipient = await signup("Reader"), stranger = await signup("Other");
  assert.equal((await workspaceAccess(pool,owner)).pilot, true);
  assert.equal(await workspaceAccess(pool,recipient), null);
  assert.equal(await workspaceAccess(pool,{ ...owner, issuer:"urn:stardust:guest" }), null);
  const event = { title: "Dinner", itemType:"meal", timeZone:"Asia/Tokyo", allDay:false, notes:"Private memo",
    startsAt:"2031-03-02T09:00:00+09:00", endsAt:"2031-03-02T10:00:00+09:00" };
  const create = { action:"create", event };
  await assert.rejects(post(recipient,create));
  await assert.rejects(post({ ...recipient, pilot:true },create));
  await assert.rejects(post({ ...owner, subject:recipient.subject },create));
  const { id } = await post(owner,create);
  const first = await read(owner);
  assert.equal(first.trips.length,0);
  assert.equal(first.events[0].date,"2031-03-01");
  assert.equal(first.events[0].timeZone,"Asia/Tokyo");
  assert.equal(first.events[0].shared,false);
  assert.equal((await read(recipient)).events.length,0);
  const allDay = await post(owner,{action:"create",event:{title:"Weekend",allDay:true,timeZone:"Asia/Tokyo",itemType:"note",
    date:"2031-02-28",lastDate:"2031-03-01"}});
  const spanning = (await read(owner)).events.find(e=>e.id===allDay.id);
  assert.equal(spanning.date,"2031-02-28");
  assert.equal(spanning.lastDate,"2031-03-01");
  assert.equal(spanning.startsAt,null);
  const email = randomUUID()+"@example.test";
  const invitation = await post(owner,{ action:"invite", id:allDay.id, email });
  const joiner = await signup("Joined later",false,email);
  assert.equal((await workspaceAccess(pool,joiner)).pilot,false);
  await post(joiner,{action:"respond",invitationId:invitation.id,status:"accepted",
    token:new URL(invitation.url).searchParams.get("invite")});
  assert.deepEqual((await read(joiner)).events.map(e=>e.title),["Weekend"]);
  const late = await post(owner,{ action:"invite",id:allDay.id,email:stranger.email });
  await pool.query(`UPDATE personal_event_invitations SET created_at=now()-interval '8 days',
    expires_at=now()-interval '1 day' WHERE id=$1`,[late.id]);
  assert.equal(await workspaceAccess(pool,stranger),null);
  await assert.rejects(post(stranger,{action:"respond",invitationId:late.id,status:"accepted"}));

  const invite = {action:"invite",id,email:recipient.email.toUpperCase()};
  const prior = await post(owner,invite);
  const current = await post(owner,invite);
  const token = new URL(current.url).searchParams.get("invite");
  assert.ok(token);
  assert.notEqual(prior.id,current.id);
  assert.equal((await workspaceAccess(pool,recipient)).pilot,false);
  assert.equal((await read(stranger,{invite:token})).invitations.length,0);
  const preview = await read(recipient,{invite:token});
  assert.equal(preview.invitations.length,1);
  assert.equal(preview.invitations[0].matched,true);
  assert.equal(preview.invitations[0].role,"viewer");
  assert(!JSON.stringify(preview).includes(event.notes));
  const accept = {action:"respond",invitationId:current.id,status:"accepted",token};
  await assert.rejects(post(stranger,accept));
  await assert.rejects(post(recipient,{...accept,token:new URL(prior.url).searchParams.get("invite")}));
  await post(recipient,accept);
  await assert.rejects(post(recipient,accept));
  const accepted = (await read(recipient)).events;
  assert.equal(accepted.length,1);
  assert.equal(accepted[0].notes,event.notes);
  assert.equal(accepted[0].participants,undefined);
  assert.equal(accepted[0].invitationId,current.id);
  const edit = {action:"update",id,revision:1,event:{...event,title:"New dinner"}};
  const grant = {action:"role",invitationId:current.id,role:"editor"};
  await assert.rejects(post(recipient,edit));
  await assert.rejects(post(recipient,grant));
  await post(owner,grant);
  await post(recipient,edit);
  await assert.rejects(post(owner,edit));
  await assert.rejects(post(recipient,{action:"delete",id,revision:2}));
  await assert.rejects(post(recipient,{action:"invite",id,email:stranger.email}));
  await post(recipient,{action:"hide",id,hidden:true});
  assert.equal((await read(recipient)).events.length,0);
  assert.equal((await read(recipient)).hidden[0].title,"New dinner");
  await post(recipient,{action:"hide",id,hidden:false});
  await post(owner,{...grant,role:"viewer"});
  await assert.rejects(post(recipient,{...edit,revision:2}));
  await post(owner,{action:"revoke",invitationId:current.id});
  assert.equal((await read(recipient)).events.length,0);
  assert.equal(await workspaceAccess(pool,recipient),null);
  await assert.rejects(post(recipient,{...edit,revision:2}));

  const next = await post(owner,invite);
  await post(recipient,{action:"respond",invitationId:next.id,status:"accepted"});
  await post(recipient,{action:"respond",invitationId:next.id,status:"declined"});
  assert.equal((await read(recipient)).events.length,0);
  await post(owner,{action:"delete",id,revision:2});
  assert.equal((await read(owner)).events.length,1);
  assert.equal((await pool.query("SELECT revision FROM personal_events WHERE id=$1 AND deleted_at IS NOT NULL",[id])).rows[0].revision,3);
  const history = await pool.query("SELECT snapshot FROM personal_event_history WHERE event_id=$1",[id]);
  assert(!JSON.stringify(history.rows).includes(token));
  assert(!JSON.stringify(history.rows).includes("token_hash"));
  await assert.rejects(pool.query("UPDATE personal_event_history SET snapshot='{}' WHERE event_id=$1",[id]));

  // Active viewer is allowed to see public trip events, not private events (including unapproved
  // proposals), without becoming an editor or getting personal RSVP controls for trip records.
  const tripId = randomUUID(), member = randomUUID(), organizer = randomUUID(), day = randomUUID();
  await pool.query(`INSERT INTO trips(id,owner_user_id,name,time_zone,default_currency,starts_on,ends_on)
    VALUES ($1,$2,'Overlay','Asia/Tokyo','JPY','2031-03-01','2031-03-31')`,[tripId,stranger.userId]);
  await pool.query(`INSERT INTO trip_members(trip_id,id,user_id,display_name,role,status)
    VALUES ($1,$2,$3,'Owner','owner','active'),($1,$4,$5,'Viewer','viewer','active')`,
    [tripId,organizer,stranger.userId,member,owner.userId]);
  await pool.query("INSERT INTO trip_days(trip_id,id,day_date) VALUES ($1,$2,'2031-03-02')",[tripId,day]);
  for (const visibility of ["private","trip"]) {
    const item = randomUUID(), expense = randomUUID();
    await pool.query(`INSERT INTO itinerary_items(trip_id,id,trip_day_id,created_by_member_id,title,starts_at,visibility)
      VALUES ($1,$2,$3,$4,'Visit',$5,$6)`,[tripId,item,day,organizer,event.startsAt,visibility]);
    await transaction(pool, async db=>{
      await db.query(`INSERT INTO expenses(trip_id,id,itinerary_item_id,payer_member_id,description,amount_minor,currency,occurred_at)
        VALUES ($1,$2,$3,$4,$5,1200,'JPY',$6)`,[tripId,expense,item,organizer,visibility,event.startsAt]);
      await db.query("INSERT INTO expense_splits(trip_id,expense_id,member_id,share_minor) VALUES ($1,$2,$3,1200)",
        [tripId,expense,organizer]);
      await db.query("UPDATE expenses SET status='posted' WHERE trip_id=$1 AND id=$2",[tripId,expense]);
    });
    await pool.query(`INSERT INTO change_requests(trip_id,id,requested_by_member_id,source,entity_type,operation,proposed_patch,reason)
      VALUES ($1,$2,$3,'member','itinerary_item','create',$4,'Plan')`,[tripId,randomUUID(),organizer,
        {title:"Plan",tripDayId:day,visibility,viewerMemberIds:[],startsAt:"2031-03-02T04:00:00Z"}]);
  }
  const overlay = (await read(owner)).events.filter(e=>e.source==="trip");
  assert.equal(overlay.length,2);
  assert(overlay.every(e=>e.tripId===tripId && e.date==="2031-03-01" && !e.private));
  assert(overlay.some(e=>e.status==="pending"));
  await pool.query(`INSERT INTO itinerary_items(trip_id,id,trip_day_id,created_by_member_id,title,item_type,starts_at,ends_at)
    VALUES ($1,$2,$3,$4,'Stay','lodging','2031-03-02T14:00:00+09:00','2031-03-21T00:00:00+09:00')`,
    [tripId,randomUUID(),day,organizer]);
  const inTokyo = date => read(owner,{from:date,to:date,zone:"Asia/Tokyo"});
  assert.deepEqual((await inTokyo("2031-03-20")).events.map(e=>e.title),["Stay"]);
  assert.deepEqual((await inTokyo("2031-03-21")).events,[]);
  const config = {authSecret:randomUUID()};
  const session = await insertSession(pool,config,{tripId,memberId:member,userId:owner.userId,role:"viewer",
    absoluteExpiresAt:new Date(Date.now()+86400000),userAgent:null});
  const viewer = await verifySession(pool,config,session.rawToken);
  assert.equal(viewer.role,"viewer");
  const overview = await getAppOverview(pool,viewer);
  assert.deepEqual(overview.expenses.map(e=>e.description),["trip"]);
  assert.equal(overview.itinerary.filter(e=>e.title==="Visit").length,1);
  await assert.rejects(post(owner,{action:"hide",id:overlay[0].id,hidden:true}));
  assert.equal((await read(stranger)).trips.length,0);
  await pool.query("UPDATE trip_members SET status='revoked' WHERE trip_id=$1 AND id=$2",[tripId,member]);
  assert.equal((await read(owner)).trips.length,0);
  assert.equal((await read(owner)).events.length,1);
  await pool.query("UPDATE app_users SET suspended_at=now() WHERE id=$1",[owner.userId]);
  await assert.rejects(read(owner));
  assert.equal((await read(joiner)).events.length,0);
  await assert.rejects(post(joiner,{action:"hide",id:allDay.id,hidden:true}));
  await pool.query("UPDATE app_users SET suspended_at=NULL WHERE id=$1",[owner.userId]);
  assert.equal((await read(joiner)).events.length,1);
  await pool.query("UPDATE workspace_pilots SET enabled=false WHERE user_id=$1",[owner.userId]);
  await assert.rejects(read(owner));
  await assert.rejects(post(owner,create));
  assert.equal((await read(joiner)).events.length,0);
  await assert.rejects(post(joiner,{action:"hide",id:allDay.id,hidden:true}));
}

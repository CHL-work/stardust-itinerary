import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readAiUsageRows } from "../../src/lib/ai/usage-summary.ts";
import { FREE_AI_CATALOG, FREE_AI_ENDPOINT } from "../../src/lib/ai/free-model.ts";
import { encryptCalendarToken } from "../../src/lib/calendar/tokens.ts";
import { inTransaction } from "../../src/lib/app/repository.ts";
import { createEvent } from "../../src/lib/workspace/events.ts";
import { CalendarChanged, CalendarUnavailable } from "../../src/lib/workspace/calendar-connection.ts";
import { listCalendarChoices, reviewCalendarChoice, commitCalendarChoice } from "../../src/lib/workspace/calendar-import.ts";

export async function testWorkspaceCalendar(pool) {
  const originalFetch=globalThis.fetch;
  const old=Object.fromEntries(["FREE_AI_ENABLED","FREE_AI_MODELS","FREE_AI_HOURLY","FREE_AI_DAILY","FREE_AI_PER_USER_DAILY"]
    .map(name=>[name,process.env[name]]));
  const actor={userId:randomUUID(),issuer:"https://accounts.google.com",subject:randomUUID(),email:randomUUID()+"@example.test",pilot:true};
  const config={authSecret:randomUUID()};
  const context={actor,pool,config,session:null};
  const day="2031-03-10", zone="Asia/Tokyo";
  const source={id:"testsource",etag:"v1",summary:"Synthetic Museum",
    start:{dateTime:day+"T12:00:00+09:00",timeZone:zone},
    end:{dateTime:day+"T14:00:00+09:00",timeZone:zone}};
  const wholeDay={id:"testallday",etag:"v1",summary:"Synthetic holidays",start:{date:"2031-03-18"},end:{date:"2031-03-20"}};
  const token=encryptCalendarToken(config.authSecret,"fake");
  const account=randomUUID();
  let aiCalls=0;
  try {
    Object.assign(process.env,{FREE_AI_ENABLED:"true",FREE_AI_MODELS:"synthetic/test:free",FREE_AI_HOURLY:"180",
      FREE_AI_DAILY:"4000",FREE_AI_PER_USER_DAILY:"100"});
    globalThis.fetch=async (url, options)=>{
      const target=String(url);
      if (target===FREE_AI_CATALOG) return Response.json({data:[{
        id:"synthetic/test:free",isFree:true,pricing:{prompt:0,completion:0},top_provider:{max_completion_tokens:8192}
      }]});
      if (target===FREE_AI_ENDPOINT) {
        assert.equal(options.method,"POST");
        assert.doesNotMatch(options.body,/Synthetic Museum|testsource|example\.test|2031-03/);
        aiCalls++;
        return Response.json({choices:[{message:{content:JSON.stringify({matches:[{index:0,reason:"same"}]})}}]});
      }
      assert.equal(options.method,"GET");
      const path=new URL(target);
      assert.equal(path.origin,"https://www.googleapis.com");
      if(path.pathname.endsWith("/events")) return Response.json({items:[path.searchParams.get("timeMin").startsWith("2031-03-17")?wholeDay:source]});
      return Response.json(path.pathname.endsWith("/testsource")?source:wholeDay);
    };
    await pool.query("INSERT INTO app_users(id,display_name) VALUES ($1,'Synthetic Calendar user')",[actor.userId]);
    await pool.query("INSERT INTO oidc_identities(issuer,subject,user_id,email_hint) VALUES ($1,$2,$3,$4)",
      [actor.issuer,actor.subject,actor.userId,actor.email]);
    await pool.query("INSERT INTO workspace_pilots(user_id,issuer,subject) VALUES ($1,$2,$3)",[actor.userId,actor.issuer,actor.subject]);
    await assert.rejects(listCalendarChoices(context,day,zone),CalendarUnavailable);
    await pool.query(`INSERT INTO workspace_google_connections
      (user_id,issuer,subject,account_subject,generation,access_encrypted,refresh_encrypted,expires_at)
      VALUES ($1,$2,$3,$4,$5,$6,$6,now()+interval '1 hour')`,[actor.userId,actor.issuer,actor.subject,account,randomUUID(),token]);
    await assert.rejects(listCalendarChoices({...context,actor:{...actor,pilot:false}},day,zone),CalendarUnavailable);
    await inTransaction(pool,db=>createEvent(db,actor,{title:source.summary,timeZone:zone,itemType:"activity",allDay:false,startsAt:source.start.dateTime}));
    const list=await listCalendarChoices(context,day,zone);
    assert.equal(list.choices.length,1);
    assert.equal(aiCalls,0);
    await assert.rejects(commitCalendarChoice(context,list.choices[0].token),CalendarChanged);
    const checked=await reviewCalendarChoice(context,list.choices[0].token);
    assert.equal(aiCalls,1);
    assert.equal(checked.advice.status,"checked");
    assert.equal(checked.advice.matches[0].title,source.summary);
    assert.equal((await readAiUsageRows(pool,actor.userId,new Date(0))).find(r=>r.feature==="calendar_duplicates")?.payer,"free");
    source.etag="changed";
    await assert.rejects(commitCalendarChoice(context,checked.token),CalendarChanged);
    source.etag="v1";
    const racing=await Promise.allSettled([commitCalendarChoice(context,checked.token),commitCalendarChoice(context,checked.token)]);
    assert.equal(racing.filter(r=>r.status==="fulfilled").length,1);
    assert(racing.find(r=>r.status==="rejected").reason instanceof CalendarChanged);
    assert.equal((await listCalendarChoices(context,day,zone)).choices.length,0);
    const second=await listCalendarChoices(context,"2031-03-18",zone);
    const preview=await reviewCalendarChoice(context,second.choices[0].token);
    const saved=await commitCalendarChoice(context,preview.token);
    const row=(await pool.query("SELECT starts_on::text, ends_on::text FROM personal_events WHERE id=$1",[saved.id])).rows[0];
    assert.deepEqual(row,{starts_on:"2031-03-18",ends_on:"2031-03-19"});
    assert.equal(aiCalls,1);
    await pool.query("UPDATE workspace_google_connections SET generation=$2 WHERE user_id=$1",[actor.userId,randomUUID()]);
    await assert.rejects(commitCalendarChoice(context,preview.token),CalendarChanged);
    await pool.query("UPDATE workspace_pilots SET enabled=false WHERE user_id=$1",[actor.userId]);
    await assert.rejects(listCalendarChoices(context,day,zone));
  } finally {
    globalThis.fetch=originalFetch;
    for(const [name,value] of Object.entries(old)) {
      if (value===undefined) delete process.env[name]; else process.env[name]=value;
    }
  }
}

import { reviewChangeRequest } from "../../src/lib/app/repository.ts";
import assert from "node:assert/strict";
import { randomUUID, randomBytes, createHash } from "node:crypto";
import { NextRequest } from "next/server";
import { insertSession, verifySession } from "../../src/lib/auth/repository.ts";
import { getAuthConfig } from "../../src/lib/auth/config.ts";
import { getPool } from "../../src/lib/db/pool.ts";
import { consentCookie, consentDetails } from "../../src/lib/mcp/consent.ts";
import { GET as authorize, POST as oauth } from "../../src/app/oauth/[action]/route.ts";
import { GET as list, POST as revoke } from "../../src/app/api/mcp/connections/route.ts";
import { POST as rpc } from "../../src/app/mcp/route.ts";

const nonce=()=>randomBytes(32).toString("base64url");
export async function testMcp(pool,connectionString) {
  const origin="https://planner.example";
  const env={APP_BASE_URL:origin, AUTH_SECRET:nonce(), DATABASE_URL:connectionString,
    GOOGLE_CLIENT_ID:"synthetic", GOOGLE_CLIENT_SECRET:nonce()};
  const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  const config=getAuthConfig();
  try {
    const tripId=randomUUID(), day=randomUUID();
    async function identity(role) {
      const userId=randomUUID(),memberId=randomUUID();
      await pool.query("INSERT INTO app_users(id,display_name) VALUES($1,'Synthetic user')",[userId]);
      await pool.query("INSERT INTO oidc_identities(issuer,subject,user_id) VALUES('https://accounts.google.com',$1,$2)",[nonce(),userId]);
      if(role==="owner") {
        await pool.query(`INSERT INTO trips(id,owner_user_id,name,time_zone,default_currency,starts_on,ends_on)
          VALUES ($1,$2,'Example trip','Asia/Tokyo','JPY','2031-03-01','2031-03-02')`,[tripId,userId]);
        await pool.query("INSERT INTO trip_days(trip_id,id,day_date) VALUES($1,$2,'2031-03-01')",[tripId,day]);
      }
      await pool.query("INSERT INTO trip_members(trip_id,id,user_id,display_name,role,status) VALUES ($1,$2,$3,'Synthetic member',$4,'active')",
        [tripId,memberId,userId,role]);
      if(role==="owner") await pool.query("INSERT INTO trip_ai_settings(trip_id,enabled,updated_by_member_id) VALUES($1,true,$2)",[tripId,memberId]);
      const {rawToken}=await insertSession(pool,config,{tripId,userId,memberId,role,absoluteExpiresAt:new Date(Date.now()+86400000),userAgent:null});
      return {session:await verifySession(pool,config,rawToken),cookie:"stardust.session="+rawToken, memberId};
    }
    const owner=await identity("owner"), editor=await identity("editor");

    const redirect_uri="https://chatgpt.com/connector_platform_oauth_redirect";
    const resource=origin+"/mcp";
    const ctx=action=>({params:Promise.resolve({action})});
    const post=(path,data,cookie="",form=false,token="")=>new NextRequest(origin+path,{method:"POST",
      headers:{"content-type":form?"application/x-www-form-urlencoded":"application/json",cookie,origin,
        ...(token?{authorization:"Bearer "+token}:{})},body:form?new URLSearchParams(data).toString():JSON.stringify(data)});
    const registration=await oauth(post("/oauth/register",{client_name:"Synthetic client",redirect_uris:[redirect_uri],
      token_endpoint_auth_method:"none"}),ctx("register"));
    assert.equal(registration.status,201);
    const {client_id}=await registration.json();
    const exchange=data=>oauth(post("/oauth/token",{client_id,resource,...data},"",true),ctx("token"));
    async function connect(who,write=true) {
      const verifier=nonce();
      const request=new URLSearchParams({client_id,state:"abc",redirect_uri,resource,response_type:"code",
        code_challenge_method:"S256",code_challenge:createHash("sha256").update(verifier).digest("base64url")});
      const started=await authorize(new NextRequest(origin+"/oauth/authorize?"+request),ctx("authorize"));
      assert.equal(started.status,303);
      const intent=started.cookies.get(consentCookie).value;
      const {proof}=await consentDetails(config,who.session,intent);
      const consent=()=>oauth(post("/oauth/authorize",{decision:"allow",proof,...(write?{write:"yes"}:{})},
        who.cookie+"; "+consentCookie+"="+intent,true),ctx("authorize"));
      const response=await consent();
      assert.equal(response.status,303);
      const q=new URL(response.headers.get("location")).searchParams;
      assert.equal(q.get("state"),"abc");
      assert.equal(q.get("iss"),origin);
      assert.equal((await consent()).status,400);
      const flow={grant_type:"authorization_code",redirect_uri,code:q.get("code"),code_verifier:verifier};
      assert.equal((await exchange({...flow,code_verifier:nonce()})).status,400);
      assert.equal((await exchange({...flow,resource:"https://other.example/mcp"})).status,400);
      const issued=await exchange(flow);
      assert.equal(issued.status,200);
      return issued.json();
    }
    const ownerToken=await connect(owner);
    const editorToken=await connect(editor);
    const view=await connect(owner,false);
    const invoke=(t,method,params={})=>rpc(post("/mcp",{jsonrpc:"2.0",id:1,method,params},"",false,t?.access_token));
    async function tool(t,name,args={},fail=false) {
      const envelope=await (await invoke(t,"tools/call",{name:"stardust_"+name,arguments:args})).json();
      assert.ok(envelope.result,name+" should have a result");
      assert.equal(Boolean(envelope.result.isError),fail,name+" "+(envelope.result.isError?envelope.result.content[0].text:""));
      return !fail && JSON.parse(envelope.result.content[0].text);
    }
    assert.equal((await invoke(null,"initialize")).status,401);
    assert.equal((await (await invoke(view,"tools/list")).json()).result.tools.length,4);
    assert.equal((await (await invoke(ownerToken,"tools/list")).json()).result.tools.length,6);
    assert.equal((await tool(ownerToken,"get_trip")).days[0].id,day);

    const startsAt="2031-03-01T11:30:00+09:00";
    const expense={description:"Synthetic receipt",payerMemberId:owner.memberId,currency:"JPY",amountMinor:101,
      splitMemberIds:[owner.memberId],occurredAt:startsAt};
    const event={title:"Private lunch",itemType:"meal",startsAt,visibility:"private",viewerMemberIds:[],tripDayId:day,linkedExpense:expense};
    const create={requestId:randomUUID(),items:[{event,reason:"Test reservation"}]};
    const [a,b]=await Promise.all([tool(ownerToken,"propose_creates",create),tool(ownerToken,"propose_creates",create)]);
    assert.deepEqual(a.proposals,b.proposals);
    assert.equal(a.status,"pending");
    assert.ok(a.replayed || b.replayed);
    await tool(ownerToken,"propose_creates",{...create,items:[{expense,reason:"Other bill"}]},true);
    const edit={requestId:randomUUID(),action:"update_pending",entityId:a.proposals[0].id,
      baseRevision:1,patch:{title:"Updated lunch"},reason:"Correct title"};
    await tool(editorToken,"propose_event_change",edit,true);
    await tool(ownerToken,"propose_event_change",edit);
    await tool(ownerToken,"propose_event_change",{...edit,requestId:randomUUID()},true);
    assert.equal((await tool(ownerToken,"list_events")).events[0].title,"Updated lunch");
    assert.equal((await tool(editorToken,"list_events")).events.length,0);
    assert.equal((await tool(ownerToken,"list_expenses")).expenses[0].amountMinor,101);
    assert.equal((await tool(editorToken,"list_expenses")).expenses.length,0);
    await tool(ownerToken,"get_balances");

    const approved=await reviewChangeRequest(pool,owner.session,tripId,a.proposals[0].id,"approve",undefined,2);
    assert.equal(approved.status,"approved");
    const recorded=(await tool(ownerToken,"list_expenses")).expenses;
    assert.equal(recorded[0].amountMinor,101);
    assert.equal(recorded[0].status,"posted");
    assert.equal(recorded[0].itineraryItemId,approved.entityId);
    assert.equal((await tool(editorToken,"list_expenses")).expenses.length,0);
    await tool(ownerToken,"get_balances");
    const refresh={grant_type:"refresh_token",refresh_token:view.refresh_token};
    const rotated=await (await exchange(refresh)).json();
    assert.equal((await invoke(view,"ping")).status,401);
    assert.equal((await invoke(rotated,"ping")).status,200);
    assert.equal((await exchange(refresh)).status,400);
    assert.equal((await invoke(rotated,"ping")).status,401);
    const connections=await (await list(new NextRequest(origin+"/api/mcp/connections",{headers:{cookie:owner.cookie}}))).json();
    assert.equal(connections.connections.length,1);
    const id=connections.connections[0].id;
    await revoke(post("/api/mcp/connections",{id},editor.cookie));
    assert.equal((await invoke(ownerToken,"ping")).status,200);
    await revoke(post("/api/mcp/connections",{id},owner.cookie));
    assert.equal((await invoke(ownerToken,"ping")).status,401);
    await pool.query("UPDATE trip_ai_settings SET enabled=false WHERE trip_id=$1",[tripId]);
    assert.equal((await invoke(editorToken,"ping")).status,401);
  } finally {
    await getPool(config).end();
    for (const [k,v] of Object.entries(old)) {if(v===undefined) delete process.env[k]; else process.env[k]=v;}
  }
}

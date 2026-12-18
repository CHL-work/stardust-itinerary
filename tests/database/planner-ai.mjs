import assert from "node:assert/strict";
import {randomUUID,randomBytes} from "node:crypto";
import sharp from "sharp";
import {sealCredential} from "../../src/lib/ai/credential-crypto.ts";
import {FREE_AI_CATALOG,FREE_AI_ENDPOINT} from "../../src/lib/ai/free-model.ts";
import {freeUsage} from "../../src/lib/ai/free-usage.ts";
import {readAiUsageRows} from "../../src/lib/ai/usage-summary.ts";
import {selectableOwnerModels,ownerModelRegistry,FREE_MODEL} from "../../src/lib/app/types.ts";
import {readAssistant, runAssistant} from "../../src/lib/workspace/assistant.ts";
import {inTransaction} from "../../src/lib/app/repository.ts";
import {changeEvent} from "../../src/lib/workspace/events.ts";

async function pilot(pool) {
  const actor={userId:randomUUID(),issuer:"https://accounts.google.com",subject:randomUUID(),email:randomUUID()+"@example.test",pilot:true};
  await pool.query("INSERT INTO app_users(id,display_name,ai_instructions) VALUES ($1,'Synthetic planner','No alpine routes')",[actor.userId]);
  await pool.query("INSERT INTO oidc_identities(issuer,subject,user_id,email_hint) VALUES ($1,$2,$3,$4)",
    [actor.issuer,actor.subject,actor.userId,actor.email]);
  await pool.query("INSERT INTO workspace_pilots(user_id,issuer,subject) VALUES ($1,$2,$3)",[actor.userId,actor.issuer,actor.subject]);
  return actor;
}

export async function testPlannerAi(pool) {
  const origin=new URL("https://planner.example.test");
  const free="synthetic/test:free", actor=await pilot(pool), other=await pilot(pool);
  const ask={action:"ask",prompt:"add brush lettering at 6pm",model:FREE_MODEL,freeModel:free,
    requestId:randomUUID(),conversationId:randomUUID(),date:"2031-03-02",zone:"Asia/Tokyo",locale:"en"};
  const proposal={action:"create",target:0,title:"Brush lettering",itemType:"activity",locationName:"Atrium",
    notes:"not in schedule",date:ask.date,endDate:"",start:"18:00",end:"19:00",timeZone:ask.zone,allDay:false};
  const originalFetch=globalThis.fetch;
  const env={FREE_AI_ENABLED:"true",FREE_AI_MODELS:free,FREE_AI_PER_USER_DAILY:"10",FREE_AI_DAILY:"4000",
    FREE_AI_HOURLY:"180",CREDENTIAL_ENCRYPTION_KEY:randomBytes(32).toString("base64"),CREDENTIAL_ENCRYPTION_KEY_VERSION:"1",
    CREDENTIAL_ENCRYPTION_PREVIOUS_KEYS:"",CREDENTIAL_KMS_KEY:""};
  const old=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  const send=(input,who=actor)=>runAssistant(pool,who,input,origin);
  const events=async()=> (await pool.query("SELECT id,title,revision,notes FROM personal_events WHERE owner_user_id=$1",[actor.userId])).rows;
  const google=selectableOwnerModels.find(id=>ownerModelRegistry[id].provider==="google");
  const freeRequests=[],paidRequests=[];
  let photoCalls=0;
  let resume,hold=false;
  const arrival=Promise.withResolvers();
  try {
    Object.assign(process.env,env);
    globalThis.fetch=async (url,options)=>{
      if (url===FREE_AI_CATALOG) return Response.json({data:[{id:free,isFree:true,
        pricing:{prompt:0,completion:0},top_provider:{max_completion_tokens:8192}}]});
      if(url===FREE_AI_ENDPOINT){
        freeRequests.push(options.body);
        if (hold) await new Promise(resolve=>{resume=resolve;arrival.resolve();});
        const content=JSON.stringify({answer:"Ready for review.",events:[proposal]});
        return Response.json({choices:[{message:{content}}],usage:{prompt_tokens:20,completion_tokens:40}});
      }
      assert.equal(new URL(url).hostname,"generativelanguage.googleapis.com");
      if(JSON.parse(options.body).contents[0].parts[0].inlineData) {
        photoCalls++;
        const extraction={facts:"Photo: pottery class 2031-03-02, 18:00. Access code XYZ910",uncertainties:[],credentials:["XYZ910"],privateUrls:[]};
        return Response.json({candidates:[{content:{parts:[{text:JSON.stringify(extraction)}]},finishReason:"STOP"}],
          usageMetadata:{promptTokenCount:22,candidatesTokenCount:7}});
      }
      paidRequests.push(options.body);
      if(options.body.includes("IMAGE_FACTS_JSON")) {
        const text=JSON.stringify({answer:"Photo XYZ910.",events:[proposal]});
        return Response.json({candidates:[{content:{parts:[{text}]},finishReason:"STOP"}],
          usageMetadata:{promptTokenCount:10,candidatesTokenCount:4}});
      }
      const text=JSON.stringify({answer:"Private reply.",events:[
        {...proposal,title:"This batch must stay atomic"},
        {...proposal,title:"Later session",start:"19:00",end:"20:00",action:"update",target:1}]});
      return Response.json({candidates:[{content:{parts:[{text}]},finishReason:"STOP"}],
        usageMetadata:{promptTokenCount:50,candidatesTokenCount:30}});
    };
    await assert.rejects(send(ask,{...actor,pilot:false}));
    await assert.rejects(send({...ask,model:google,freeModel:undefined}),{code:"model"});
    const first=await send(ask);
    assert.equal(first.turns[0].review,"pending");
    assert.equal(first.turns[0].drafts[0].event.startsAt,"2031-03-02T09:00:00.000Z");
    assert.equal((await events()).length,0);
    assert.deepEqual((await readAssistant(pool,other,ask.conversationId)).turns,[]);
    const apply={action:"apply",requestId:ask.requestId};
    await assert.rejects(send(apply,other),{code:"stale"});
    await assert.rejects(send({...ask,prompt:"a different message"}),{code:"stale"});
    await send(ask);
    assert.equal(freeRequests.length,1);
    await Promise.all([send(apply),send(apply)]);
    const [saved]=await events();
    assert.equal((await events()).length,1);
    assert.equal(saved.title,proposal.title);
    assert.equal((await freeUsage(pool,actor.userId)).mine,1);
    assert.equal((await readAiUsageRows(pool,actor.userId,new Date(0))).find(r=>r.feature==="planning").payer,"free");
    await assert.rejects(send({...apply,action:"dismiss"}),{code:"stale"});

    const bind={userId:actor.userId,provider:"google"};
    const sealed=sealCredential("synthetic-"+randomUUID(),bind);
    await pool.query(`INSERT INTO user_ai_credentials(user_id,provider,ciphertext,nonce,key_version,key_hint,validated_at)
      VALUES($1,'google',$2,$3,$4,'ABCD',now())`,[actor.userId,sealed.ciphertext,sealed.nonce,sealed.keyVersion]);
    const edit={...ask,requestId:randomUUID(),prompt:"move brush lettering later",model:google,freeModel:undefined,effort:"medium"};
    const preview=await send(edit);
    assert(!preview.models.includes(FREE_MODEL));
    assert.equal(preview.turns.at(-1).review,"pending");
    assert.match(paidRequests[0],/Brush lettering/);
    assert.match(paidRequests[0],/No alpine routes/);
    assert.doesNotMatch(paidRequests[0],/not in schedule|@example.test/);
    assert.equal(JSON.parse(paidRequests[0]).generationConfig.thinkingConfig.thinkingLevel,"medium");
    assert.equal((await readAssistant(pool,actor)).model,google);
    await inTransaction(pool,db=>changeEvent(db,actor,{action:"invite",id:saved.id,email:other.email},origin));
    await assert.rejects(send({...apply,requestId:edit.requestId}),{code:"stale"});
    assert.equal((await events()).length,1);
    await send({action:"dismiss",requestId:edit.requestId});
    const data=(await sharp({create:{width:8,height:8,channels:3,background:"white"}}).png().toBuffer()).toString("base64");
    const images=[{mediaType:"image/png",data}];
    await assert.rejects(send({...ask,images,requestId:randomUUID()}));
    assert.equal(photoCalls,0);
    const photo={...edit,requestId:randomUUID(),prompt:"",images};
    const fromImage=await send(photo);
    assert.equal(photoCalls,1);
    assert.equal(fromImage.turns.at(-1).review,"pending");
    assert.doesNotMatch(JSON.stringify(fromImage),/XYZ910|inlineData/);
    assert(!JSON.stringify(fromImage).includes(data));
    assert.match(paidRequests.at(-1),/Photo: pottery class/);
    assert.doesNotMatch(paidRequests.at(-1),/XYZ910|inlineData/);
    const metered=await pool.query("SELECT input_tokens,output_tokens FROM workspace_ai_turns WHERE request_id=$1",[photo.requestId]);
    assert.deepEqual(metered.rows[0],{input_tokens:"32",output_tokens:"11"});
    await send(photo);
    assert.equal(photoCalls,1);
    await send({action:"dismiss",requestId:photo.requestId});
    await assert.rejects(send({...ask,requestId:randomUUID()}),{code:"model"});
    await pool.query("UPDATE account_ai_preferences SET show_free_models=true WHERE user_id=$1",[actor.userId]);
    const later={...ask,prompt:"again tomorrow",requestId:randomUUID()};
    hold=true;
    const task=send(later);
    try {
      await Promise.race([task,arrival.promise]);
      const running=await readAssistant(pool,actor);
      assert.equal(running.turns.at(-1).status,"started");
      await assert.rejects(send({...later,requestId:randomUUID()}),{code:"busy"});
      assert.doesNotMatch(freeRequests.at(-1),/No alpine routes|not in schedule|Private reply|move brush lettering later|Atrium/);
    } finally {resume?.();await task;}
    assert.equal((await readAssistant(pool,actor)).turns.at(-1).status,"succeeded");
    process.env.FREE_AI_PER_USER_DAILY="2";
    await assert.rejects(send({...later,requestId:randomUUID()}),{code:"limit"});
    await pool.query("UPDATE workspace_pilots SET enabled=false WHERE user_id=$1",[actor.userId]);
    await assert.rejects(readAssistant(pool,actor));
    await assert.rejects(send({...apply,requestId:later.requestId}));
  } finally {
    globalThis.fetch=originalFetch;
    for(const [key,value] of Object.entries(old)) {
      if(value===undefined) delete process.env[key]; else process.env[key]=value;
    }
  }
}

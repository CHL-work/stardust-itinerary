import { describe, expect, it, vi } from "vitest";
import { FREE_MODEL } from "@/lib/app/types";
import { createAiImageDraft } from "@/lib/ai/image-client";
import { createAssistant, draftDay, PlannerFailure, plannerChoices, quickExpiry, selectedChoice, type PlannerRequest } from "./assistant-client";
import type { AssistantState, AssistantTurn } from "./assistant-contract";

const context = {date:"2033-03-02", zone:"Asia/Tokyo", locale:"en" as const};
const model = "synthetic-paid", freeModel = "example/text:free";
const previous = "4ba53eff-d2ca-48bb-aa9e-92854db161c2";
const state: AssistantState = {
  models:[model,FREE_MODEL], model, freeModel:null, freeModels:[freeModel], conversationId:previous,
  conversations:[{id:previous,title:"Dinner",updatedAt:"2025-02-02T10:00:00Z"}], turns:[],
};
const pending: AssistantTurn = {
  requestId:"2b6a4c11-8cbe-4ccf-8790-9db1de68acca", createdAt:"2025-02-02T10:00:00Z",
  model, prompt:"Dinner?", answer:"Review", status:"succeeded", review:"pending",
  drafts:[{action:"create",event:{title:"Dinner",itemType:"meal",timeZone:"Asia/Tokyo",allDay:false,
    startsAt:"2033-03-02T16:00:00Z"}}],
};

describe("account planner assistant", () => {
  it("never invents models or silently converts a selected free route to paid", () => {
    expect(plannerChoices(state)).toEqual([{model},{model:FREE_MODEL,freeModel}]);
    expect(selectedChoice({...state,models:[model]}, {model:FREE_MODEL,freeModel})).toBeNull();
    expect(selectedChoice({...state,model:FREE_MODEL,freeModel:"missing/free"}, null)).toBeNull();
    expect(selectedChoice({...state,models:[FREE_MODEL]}, {model})).toBeNull();
    expect(plannerChoices({...state,models:[],freeModels:[]})).toEqual([]);
  });

  it("keeps the selected day and active conversation, with no personal context in requests", async () => {
    const calls: PlannerRequest[] = [];
    const client = createAssistant(async (id, command) => {
      if (command?.action !== "ask") return state;
      calls.push(command);
      return {...state,conversationId:id!,turns:[{...pending,requestId:command.requestId}]};
    });
    await client.refresh();
    client.change({prompt:"  tomorrow at 3? ", effort:"medium"});
    const sending = client.ask(context,true);
    expect(client.get().phase).toBe("asking");
    expect(client.ask(context,true)).toBeUndefined();
    await sending;
    expect(calls).toEqual([{...context,action:"ask",prompt:"tomorrow at 3?",model,effort:"medium",conversationId:previous,requestId:expect.any(String)}]);
    expect(client.get().prompt).toBe("");
    client.change({prompt:"lunch",model:{model:FREE_MODEL,freeModel}});
    await client.ask(context,false);
    expect(calls[1]).toEqual({...context,action:"ask",prompt:"lunch",model:FREE_MODEL,freeModel,conversationId:previous,requestId:expect.any(String)});
  });

  it("preserves full history, but starts a fresh quick turn after the ten-minute cutoff", async () => {
    const history={...state,turns:[pending]};
    expect(quickExpiry(history)).toEqual(Date.parse(pending.createdAt)+600_000);
    expect(quickExpiry({...state,turns:[{...pending,status:"started"}]})).toBeNull();
    const read=vi.fn<(id?:string, action?:PlannerRequest)=>Promise<AssistantState>>().mockResolvedValue(history);
    const client=createAssistant(read);
    await client.refresh();
    client.change({prompt:"alright"});
    await client.ask(context,true);
    expect(read.mock.calls.at(-1)?.[0]).not.toEqual(previous);
    client.select();
    expect(client.get().data?.turns).toEqual([]);
    expect(client.get().data?.conversations).toEqual(state.conversations);
    await client.refresh();
    expect(client.get().data?.conversationId).toBeNull();
    await client.select(previous);
    expect(client.get().data?.turns).toEqual([pending]);
  });

  it("requires explicit confirmation, sends IDs only and resolves the displayed local date", async () => {
    const read=vi.fn(async (_id?:string, command?:PlannerRequest):Promise<AssistantState>=>({
      ...state,turns:[command?.action==="apply"?{...pending,review:"applied"}:pending],
    }));
    const client=createAssistant(read);
    await client.refresh();
    expect(client.review("not-this-draft","apply")).toBeUndefined();
    expect(read).toHaveBeenCalledTimes(1);
    const saving=client.review(pending.requestId,"apply");
    expect(client.review(pending.requestId,"dismiss")).toBeUndefined();
    const result=await saving;
    expect(result?.review).toBe("applied");
    expect(read.mock.calls.at(-1)?.[1]).toEqual({requestId:pending.requestId,action:"apply"});
    expect(client.review(pending.requestId,"apply")).toBeUndefined();
    expect(draftDay(pending,context.zone)).toBe("2033-03-03");
    expect(draftDay({...pending,drafts:[{action:"create",event:{...pending.drafts[0]!.event,allDay:true,date:"2033-03-02"}}]},context.zone)).toBe("2033-03-02");
  });

  it("recovers a lost answer using only GET and never replays the paid request", async () => {
    const writes:PlannerRequest[]=[];
    const client=createAssistant(async (_id, action)=>{
      if (action) { writes.push(action); throw new TypeError("offline"); }
      return {...state,turns:writes.length?[{...pending,requestId:writes[0]!.requestId}]:[]};
    });
    await client.refresh();
    client.change({prompt:"dinner"});
    await client.ask(context,false);
    expect(writes).toHaveLength(1);
    expect(client.get()).toMatchObject({phase:"idle",prompt:"",error:null,data:{turns:[{review:"pending"}]}});
  });

  it("supports photo-only personal requests, never sending pictures over a free route", async () => {
    const input = { mediaType: "image/jpeg" as const, data: "c3ludGhldGlj" };
    const revoke = vi.fn();
    const pictures = createAiImageDraft({ revoke, prepare: async () => ({
      id: "photo", previewUrl: "blob:photo", width: 320, height: 200, input,
    }) });
    const writes: PlannerRequest[] = [];
    const client = createAssistant(async (_id, command) => {
      if (!command) return state;
      writes.push(command);
      return {...state, turns:[{...pending, requestId:command.requestId}]};
    }, pictures);
    await client.refresh();
    await pictures.add([new File([], "synthetic.jpg")]);
    client.change({model:{model:FREE_MODEL,freeModel}});
    expect(client.ask(context,true)).toBeUndefined();
    expect(writes).toHaveLength(0);
    client.change({model:{model}});
    await client.ask(context,true);
    expect(writes[0]).toMatchObject({action:"ask",prompt:"",images:[input],model});
    expect(pictures.getSnapshot().images).toHaveLength(0);
    expect(revoke).toHaveBeenCalledWith("blob:photo");
    await pictures.add([new File([], "synthetic.jpg")]);
    client.reset();
    expect(revoke).toHaveBeenCalledTimes(2);
  });

  it("forgets the entire transcript on lost pilot access or disposal, even with stale responses", async () => {
    const client=createAssistant(async (_id, action)=>{
      if (action) throw new PlannerFailure(403,"unavailable");
      return {...state,turns:[pending]};
    });
    await client.refresh();
    client.change({prompt:"add",effort:"high"});
    await client.ask(context,false);
    expect(client.get()).toMatchObject({data:null,prompt:"",error:"unavailable",effort:undefined});
    const old=client.refresh();
    client.reset();
    await old;
    expect(client.get().data).toBeNull();
  });
});

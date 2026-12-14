import { describe, expect, it } from "vitest";
import { permittedCallback } from "./clients";
import { checkVersion, handshake, modern } from "./protocol";
import { unique } from "./common";

describe("MCP client boundaries",()=>{
  it.each(["https://claude.ai/api/mcp/auth_callback","https://chatgpt.com/connector_platform_oauth_redirect",
    "https://chatgpt.com/connector/oauth/abc-123","http://127.0.0.1:45813/callback",
    "https://oauth-redirect.googleusercontent.com/r/example"])("allows registered callback %s",uri=>{
    expect(permittedCallback(uri)).toBe(true);
  });
  it.each(["https://chatgpt.com.example/connector_platform_oauth_redirect",
    "https://claude.ai/api/mcp/auth_callback?next=abc","http://localhost.example:1234/callback",
    "http://localhost/callback","https://claude.ai/api/mcp/auth_callback#x",
    "https://claude.ai@chatgpt.com/connector_platform_oauth_redirect","https://chatgpt.com/other"])("rejects %s",uri=>{
    expect(permittedCallback(uri)).toBe(false);
  });
  it("rejects duplicate resource parameters",()=>{
    expect(()=>unique(new URLSearchParams("resource=test&resource=test"))).toThrow();
  });
});
describe("Streamable HTTP",()=>{
  const base={jsonrpc:"2.0",id:1} as const;
  it("initializes a legacy host or discovers modern tools",async()=>{
    const legacy=handshake({...base,method:"initialize",params:{protocolVersion:"2025-06-18"}},false);
    expect((await legacy!.json()).result.protocolVersion).toBe("2025-06-18");
    const result=await handshake({...base,method:"server/discover"},true)!.json();
    expect(result.result.supportedVersions).toContain(modern);
    expect(result.result.capabilities.tools).toEqual({});
    expect(handshake({jsonrpc:"2.0",method:"notifications/initialized"},false)?.status).toBe(202);
  });
  it("checks modern method, name and version headers before dispatch",()=>{
    const rpc={...base,method:"tools/call",params:{_meta:{"io.modelcontextprotocol/protocolVersion":modern},name:"stardust_get_trip"}};
    const validate=(extra:Record<string,string>)=>checkVersion(new Request("https://planner.example/mcp",{
      headers:{"Mcp-Method":rpc.method,"Mcp-Name":rpc.params.name,"Mcp-Protocol-Version":modern,...extra},
    }),rpc);
    expect(validate({})).toBeNull();
    for(const field of ["Mcp-Name","Mcp-Protocol-Version","Mcp-Method"]) expect(validate({[field]:"wrong"})?.status).toBe(400);
  });
});

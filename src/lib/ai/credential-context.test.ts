import { access, mkdtemp, rm, utimes } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  activeAiCredential, AiCredentialContextMissingError, withOperatorAiCredential, withUserAiCredential,
} from "@/lib/ai/credential-context";
import { providerEnvironment } from "@/lib/ai/provider-environment";
import { geminiEndpoint } from "@/lib/ai/gemini";
import { tripDestinationProviderEnvironment } from "@/lib/ai/trip-destination-provider";

const operatorEnv = {
  PATH: "/usr/bin", HOME: "/home/app", CODEX_HOME: "/home/app/.codex", CLAUDE_CONFIG_DIR: "/home/app/.claude",
  CODEX_API_KEY: "operator-openai", OPENAI_API_KEY: "operator-openai", ANTHROPIC_API_KEY: "operator-anthropic",
  STARDUST_GEMINI_API_KEY: "operator-gemini", DATABASE_URL: "postgresql://secret",
};

describe("per-request AI credentials", () => {
  it("refuses every provider outside a credential context instead of falling back to the operator", () => {
    expect(activeAiCredential()).toBeUndefined();
    expect(() => providerEnvironment(operatorEnv)).toThrow(AiCredentialContextMissingError);
    expect(() => geminiEndpoint(operatorEnv)).toThrow(AiCredentialContextMissingError);
    expect(() => tripDestinationProviderEnvironment(operatorEnv)).toThrow(AiCredentialContextMissingError);
  });

  it("uses the operator's keys only inside an explicit operator context", async () => {
    await withOperatorAiCredential(async () => {
      expect(providerEnvironment(operatorEnv)).toMatchObject({ CODEX_API_KEY: "operator-openai", ANTHROPIC_API_KEY: "operator-anthropic" });
      expect(geminiEndpoint(operatorEnv)?.apiKey).toBe("operator-gemini");
      expect(tripDestinationProviderEnvironment(operatorEnv)).toMatchObject({ CODEX_API_KEY: "operator-openai" });
    });
    expect(activeAiCredential()).toBeUndefined();
  });

  it("runs the Codex destination lookup on a requester's own OpenAI key, never the operator's (JOB-094)", async () => {
    await withUserAiCredential({ source: "own", provider: "openai", apiKey: "user-openai", vertex: null }, async () => {
      const env = tripDestinationProviderEnvironment(operatorEnv);
      expect(env).toMatchObject({ CODEX_API_KEY: "user-openai", OPENAI_API_KEY: "user-openai" });
      expect(Object.values(env)).not.toContain("operator-openai");
      expect(env.CODEX_HOME).toContain("stardust-ai-key-");
    });
    // A shared key, or a key for another provider, never runs this lookup.
    await withUserAiCredential({ source: "shared", provider: "openai", apiKey: "shared-openai", vertex: null }, async () => {
      expect(() => tripDestinationProviderEnvironment(operatorEnv)).toThrow(AiCredentialContextMissingError);
    });
    await withUserAiCredential({ source: "own", provider: "anthropic", apiKey: "user-anthropic", vertex: null }, async () => {
      expect(() => tripDestinationProviderEnvironment(operatorEnv)).toThrow(AiCredentialContextMissingError);
    });
  });

  it("replaces every operator key and profile directory with the user's key and a private directory", async () => {
    let seen: Record<string, string> = {};
    let directory = "";
    await withUserAiCredential({ source: "own", provider: "anthropic", apiKey: "user-anthropic", vertex: null }, async () => {
      seen = providerEnvironment(operatorEnv);
      directory = seen.HOME!;
      await access(seen.CODEX_HOME!);
      await access(seen.CLAUDE_CONFIG_DIR!);
      expect(geminiEndpoint(operatorEnv)).toBeNull();
    });
    expect(seen.ANTHROPIC_API_KEY).toBe("user-anthropic");
    expect(seen).not.toHaveProperty("CODEX_API_KEY");
    expect(seen).not.toHaveProperty("OPENAI_API_KEY");
    expect(JSON.stringify(seen)).not.toMatch(/operator-|postgresql/u);
    expect(directory).not.toBe("/home/app");
    await expect(access(directory)).rejects.toMatchObject({ code: "ENOENT" });
  });

  it("keeps concurrent users' requests apart", async () => {
    const results = await Promise.all(["user-a", "user-b"].map((apiKey) =>
      withUserAiCredential({ source: "own", provider: "openai", apiKey, vertex: null }, async () => {
        await new Promise((resolve) => setTimeout(resolve, 5));
        return providerEnvironment(operatorEnv);
      })));
    expect(results.map((env) => env.CODEX_API_KEY)).toEqual(["user-a", "user-b"]);
    expect(results[0]!.CODEX_HOME).not.toBe(results[1]!.CODEX_HOME);
  });

  it("sweeps provider directories left behind by earlier requests, but not recent ones", async () => {
    const stale = await mkdtemp(join(tmpdir(), "stardust-ai-key-"));
    const recent = await mkdtemp(join(tmpdir(), "stardust-ai-key-"));
    const twoHoursAgo = new Date(Date.now() - 2 * 60 * 60 * 1000);
    await utimes(stale, twoHoursAgo, twoHoursAgo);
    try {
      await withUserAiCredential({ source: "own", provider: "openai", apiKey: "user-a", vertex: null }, async () => undefined);
      await expect(access(stale)).rejects.toMatchObject({ code: "ENOENT" });
      await access(recent);
    } finally {
      await rm(stale, { recursive: true, force: true });
      await rm(recent, { recursive: true, force: true });
    }
  });

  it("gives Gemini the user's own key, including a Vertex AI project", async () => {
    await withUserAiCredential({ source: "shared", provider: "google", apiKey: "user-gemini",
      vertex: { project: "synthetic-project", location: "global" } }, async () => {
      const endpoint = geminiEndpoint(operatorEnv);
      expect(endpoint?.apiKey).toBe("user-gemini");
      expect(endpoint?.url("gemini-4-hydrogen")).toContain("/projects/synthetic-project/locations/global/");
    });
  });

  it("keeps a user's Vertex express route through the isolated credential context", async () => {
    await withUserAiCredential({ source: "own", provider: "google", apiKey: "synthetic-express", vertex: null, vertexExpress: true }, async () => {
      const endpoint = geminiEndpoint(operatorEnv);
      expect(endpoint?.url("gemini-4-hydrogen")).toBe("https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-4-hydrogen:generateContent");
      expect(endpoint?.apiKey).toBe("synthetic-express");
    });
  });
});

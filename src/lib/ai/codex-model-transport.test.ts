import { createHash } from "node:crypto";
import { createServer } from "node:http";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Duplex } from "node:stream";
import { Codex } from "@openai/codex-sdk";
import { describe, expect, it } from "vitest";
import { lockedDownCodexConfig } from "@/lib/ai/codex-lockdown";

type Capture = {
  generate?: boolean;
  model?: string;
  reasoning?: { effort?: string; context?: string };
  text?: { verbosity?: string; format?: { type?: string; strict?: boolean; schema?: unknown } };
  tools?: { type: string; name?: string }[];
};

// Real installed CLI, dummy credential, isolated home and a loopback-only Responses stand-in.
// Reject every request immediately: this verifies wire metadata, never a live provider answer.
async function captureRequest(model: string, search: boolean): Promise<Capture[]> {
  const captured: Capture[] = [];
  const sockets = new Set<Duplex>();
  const record = (bytes: Buffer | string) => {
    const value = JSON.parse(bytes.toString());
    captured.push(value.response ?? value);
  };
  const error = { error: { type: "invalid_request_error", code: "capture_stop", message: "capture stop" } };
  const server = createServer((request, response) => {
    const chunks: Buffer[] = [];
    request.on("data", (chunk: Buffer) => chunks.push(chunk));
    request.on("end", () => {
      if (chunks.length) record(Buffer.concat(chunks));
      response.writeHead(400, { "content-type": "application/json" });
      response.end(JSON.stringify(error));
    });
  });
  server.on("connection", (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
  });
  server.on("upgrade", (request, socket) => {
    const accept = createHash("sha1").update(`${request.headers["sec-websocket-key"]}258EAFA5-E914-47DA-95CA-C5AB0DC85B11`).digest("base64");
    socket.write(`HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\nSec-WebSocket-Accept: ${accept}\r\n\r\n`);
    let buffer = Buffer.alloc(0);
    const parts: Buffer[] = [];
    socket.on("data", (chunk: Buffer) => {
      buffer = Buffer.concat([buffer, chunk]);
      while (buffer.length >= 2) {
        const final = (buffer[0]! & 0x80) !== 0;
        const opcode = buffer[0]! & 0x0f;
        const masked = (buffer[1]! & 0x80) !== 0;
        let length = buffer[1]! & 0x7f;
        let offset = 2;
        if (length === 126) {
          if (buffer.length < 4) return;
          length = buffer.readUInt16BE(2); offset = 4;
        } else if (length === 127) {
          if (buffer.length < 10) return;
          length = Number(buffer.readBigUInt64BE(2)); offset = 10;
        }
        const maskOffset = offset;
        if (masked) offset += 4;
        if (buffer.length < offset + length) return;
        const payload = Buffer.from(buffer.subarray(offset, offset + length));
        if (masked) for (let index = 0; index < payload.length; index += 1) payload[index] = payload[index]! ^ buffer[maskOffset + (index % 4)]!;
        buffer = buffer.subarray(offset + length);
        if (opcode === 8) { socket.destroy(); return; }
        if (opcode !== 1 && opcode !== 0) continue;
        parts.push(payload);
        if (!final) continue;
        record(Buffer.concat(parts.splice(0)));
        const failure = Buffer.from(JSON.stringify({ type: "error", status: 400, ...error }));
        const header = Buffer.from([0x81, 126, failure.length >> 8, failure.length & 0xff]);
        socket.end(Buffer.concat([header, failure, Buffer.from([0x88, 0])]));
      }
    });
    socket.on("error", () => {});
  });
  const stateDirectory = await mkdtemp(join(tmpdir(), "stardust-codex-wire-"));
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 40_000);
  try {
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    const address = server.address();
    if (!address || typeof address === "string") throw new Error("Loopback listener unavailable");
    const codex = new Codex({
      baseUrl: `http://127.0.0.1:${address.port}/v1`,
      env: { PATH: process.env.PATH ?? "", SYSTEMROOT: process.env.SYSTEMROOT ?? "", TEMP: stateDirectory,
        TMP: stateDirectory, HOME: stateDirectory, USERPROFILE: stateDirectory, CODEX_HOME: stateDirectory,
        CODEX_API_KEY: "sk-synthetic-loopback-only" },
      config: lockedDownCodexConfig,
    });
    const thread = codex.startThread({ model, modelReasoningEffort: model.endsWith("sol") ? "low" : "medium",
      sandboxMode: "read-only", workingDirectory: stateDirectory, skipGitRepoCheck: true,
      webSearchMode: search ? "live" : "disabled", approvalPolicy: "never" });
    const { events } = await thread.runStreamed("Return a message saying ok.", {
      signal: controller.signal,
      outputSchema: { type: "object", properties: { message: { type: "string" } }, required: ["message"], additionalProperties: false },
    });
    // SDK run() breaks on turn.failed. Its generator then removes the child's error listeners
    // before that child has necessarily exited; aborting during cleanup can emit an unhandled
    // AbortError. Drain the stream instead, so the SDK awaits process exit with listeners intact.
    let turnFailed = false;
    try {
      for await (const event of events) {
        if (event.type === "turn.failed") turnFailed = true;
      }
    } catch (error) {
      // The loopback server deliberately refuses generation. No other stream/timeout error is OK.
      expect(turnFailed).toBe(true);
      expect(error).toBeInstanceOf(Error);
      expect((error as Error).message).toMatch(/^Codex Exec exited with code 1:/u);
    }
    expect(controller.signal.aborted, "the CLI must exit before the capture deadline").toBe(false);
    expect(turnFailed, "the CLI must report the loopback refusal").toBe(true);
    return captured;
  } finally {
    clearTimeout(timer);
    // Abort only on the deadline above, never after the SDK has disposed its child listeners.
    for (const socket of sockets) socket.destroy();
    await new Promise<void>((resolve) => server.close(() => resolve()));
    // The CLI can finish emitting its error before Windows releases its SQLite handles.
    await rm(stateDirectory, { recursive: true, force: true, maxRetries: 20, retryDelay: 100 });
  }
}

describe("installed Codex model transport", () => {
  it.each([
    ["gpt-6.2-sol", true], ["gpt-6.2-astra", false],
  ] as const)("uses known-model metadata and structured output for %s", async (model, search) => {
    const requests = await captureRequest(model, search);
    expect(requests.length).toBeGreaterThan(0);
    for (const request of requests) {
      expect(request.model).toBe(model);
      expect(request.reasoning).toMatchObject({ effort: model.endsWith("sol") ? "low" : "medium", context: "all_turns" });
      expect(request.text).toMatchObject({ verbosity: "low" });
      // Known GPT-6.2 models use incremental tools; classic request_user_input must not reappear.
      expect(request.tools ?? []).toEqual([]);
    }
    // The CLI may first warm the connection with generate=false and no output schema.
    const generationRequests = requests.filter((request) => request.generate !== false);
    expect(generationRequests.length).toBeGreaterThan(0);
    for (const request of generationRequests) {
      expect(request.text?.format).toMatchObject({ type: "json_schema", strict: true, schema: { required: ["message"], additionalProperties: false } });
    }
  }, 45_000);
});

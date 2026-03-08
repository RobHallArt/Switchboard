import { describe, test, expect, afterEach } from "bun:test";
import { createEventBus } from "../src/api/events";
import type { EventBus, SwitchboardEvent } from "../src/api/events";
import { createAPIServer } from "../src/api/server";
import type { APIServer } from "../src/api/server";
import type { Registrar, Registration } from "../src/sip/registrar";
import type { DialogManager, Dialog } from "../src/sip/dialog";

// ─── Mocks ──────────────────────────────────────────────────────────────────

function mockRegistrar(registrations: Registration[] = []): Registrar {
  return {
    handleRegister() {},
    lookup() { return undefined; },
    lookupByUser() { return undefined; },
    getAll() { return registrations; },
    startCleanup() {},
    stopCleanup() {},
  };
}

function mockDialogManager(dialogs: Dialog[] = []): DialogManager {
  return {
    createDialog(params: any) { return { ...params, id: "mock", createdAt: Date.now() } as Dialog; },
    findDialog() { return undefined; },
    findDialogByCallId() { return undefined; },
    findDialogByBranch() { return undefined; },
    updateDialogState() {},
    removeDialog() {},
    getActiveDialogs() { return dialogs; },
    createTransaction() { return { id: "t", branch: "b", method: "m", state: "trying" as const, createdAt: Date.now() }; },
    findTransaction() { return undefined; },
    removeTransaction() {},
    startCleanup() {},
    stopCleanup() {},
  };
}

// ─── Event Bus Tests ────────────────────────────────────────────────────────

describe("EventBus", () => {
  test("emit fires type-specific listeners", () => {
    const bus = createEventBus();
    const events: SwitchboardEvent[] = [];

    bus.on("registration", (e) => events.push(e));
    bus.emit("registration", { action: "registered" });

    expect(events.length).toBe(1);
    expect(events[0].type).toBe("registration");
    expect(events[0].data.action).toBe("registered");
  });

  test("emit fires global listeners via onAll", () => {
    const bus = createEventBus();
    const events: SwitchboardEvent[] = [];

    bus.onAll((e) => events.push(e));
    bus.emit("call:start", { callId: "abc" });
    bus.emit("call:end", { callId: "abc" });

    expect(events.length).toBe(2);
    expect(events[0].type).toBe("call:start");
    expect(events[1].type).toBe("call:end");
  });

  test("off removes a listener", () => {
    const bus = createEventBus();
    const events: SwitchboardEvent[] = [];
    const listener = (e: SwitchboardEvent) => events.push(e);

    bus.on("registration", listener);
    bus.emit("registration", { action: "registered" });
    bus.off("registration", listener);
    bus.emit("registration", { action: "unregistered" });

    expect(events.length).toBe(1);
  });

  test("offAll removes a global listener", () => {
    const bus = createEventBus();
    const events: SwitchboardEvent[] = [];
    const listener = (e: SwitchboardEvent) => events.push(e);

    bus.onAll(listener);
    bus.emit("call:start", { callId: "a" });
    bus.offAll(listener);
    bus.emit("call:end", { callId: "a" });

    expect(events.length).toBe(1);
  });

  test("listener errors don't crash other listeners", () => {
    const bus = createEventBus();
    const events: SwitchboardEvent[] = [];

    bus.on("registration", () => { throw new Error("boom"); });
    bus.on("registration", (e) => events.push(e));
    bus.emit("registration", { action: "registered" });

    expect(events.length).toBe(1);
  });

  test("event has correct shape", () => {
    const bus = createEventBus();
    let captured: SwitchboardEvent | null = null;

    bus.on("call:dtmf", (e) => { captured = e; });
    const before = Date.now();
    bus.emit("call:dtmf", { digit: "5" });
    const after = Date.now();

    expect(captured).not.toBeNull();
    expect(captured!.type).toBe("call:dtmf");
    expect(captured!.data.digit).toBe("5");
    expect(captured!.timestamp).toBeGreaterThanOrEqual(before);
    expect(captured!.timestamp).toBeLessThanOrEqual(after);
  });

  test("type-specific listener doesn't fire for other types", () => {
    const bus = createEventBus();
    const events: SwitchboardEvent[] = [];

    bus.on("call:start", (e) => events.push(e));
    bus.emit("call:end", { callId: "x" });

    expect(events.length).toBe(0);
  });
});

// ─── API Server Tests ───────────────────────────────────────────────────────

describe("API Server", () => {
  let server: APIServer;
  let eventBus: EventBus;
  let baseUrl: string;

  let lastHangupCallId: string | null = null;

  function startServer(opts: {
    registrations?: Registration[];
    dialogs?: Dialog[];
    flowConfig?: any;
    hangupResult?: boolean;
  } = {}) {
    eventBus = createEventBus();
    let flowConfig = opts.flowConfig;
    lastHangupCallId = null;

    server = createAPIServer({
      port: 0, // Ephemeral port
      registrar: mockRegistrar(opts.registrations || []),
      dialogManager: mockDialogManager(opts.dialogs || []),
      eventBus,
      getFlowConfig: () => flowConfig,
      setFlowConfig: (c) => { flowConfig = c; },
      getActiveSessionCount: () => 0,
      hangupSession: (callId) => { lastHangupCallId = callId; return opts.hangupResult ?? false; },
      configPath: "/tmp/switchboard-test-extensions.json",
      startedAt: Date.now() - 5000,
    });

    baseUrl = `http://localhost:${server.port}`;
  }

  afterEach(() => {
    if (server) server.close();
  });

  test("GET /api/status returns server summary", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/status`);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.uptime).toBeGreaterThanOrEqual(0);
    expect(body.registrations).toBe(0);
    expect(body.activeCalls).toBe(0);
    expect(body.flowSessions).toBe(0);
    expect(body.flowExtensions).toBe(0);
  });

  test("GET /api/registrations returns registrations", async () => {
    const now = Date.now();
    startServer({
      registrations: [
        {
          aor: "sip:200@10.0.0.1",
          user: "200",
          contactUri: "sip:200@10.0.0.50:5060",
          contactAddress: "10.0.0.50",
          contactPort: 5060,
          expires: now + 3600_000,
          registeredAt: now,
        },
      ],
    });

    const res = await fetch(`${baseUrl}/api/registrations`);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.length).toBe(1);
    expect(body[0].user).toBe("200");
    expect(body[0].ttl).toBeGreaterThan(0);
  });

  test("GET /api/extensions returns empty array when no config", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/extensions`);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body).toEqual([]);
  });

  test("PUT /api/extensions validates and reloads config", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/extensions`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([
        { number: "100", name: "Test", flow: [{ type: "hangup" }] },
      ]),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.extensions.length).toBe(1);
    expect(body.extensions[0].number).toBe("100");

    // Verify it was persisted — GET should now return the new config
    const getRes = await fetch(`${baseUrl}/api/extensions`);
    const getBody = await getRes.json();
    expect(getBody.length).toBe(1);
    expect(getBody[0].number).toBe("100");
  });

  test("PUT /api/extensions rejects invalid JSON", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/extensions`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: "not json{{{",
    });

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toBeDefined();
  });

  test("PUT /api/extensions rejects invalid config structure", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/extensions`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ not: "an array" }),
    });

    expect(res.status).toBe(400);
    const body = await res.json();
    expect(body.error).toContain("array");
  });

  test("GET /api/calls returns call data", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/calls`);
    expect(res.status).toBe(200);

    const body = await res.json();
    expect(body.proxyCalls).toEqual([]);
    expect(body.flowSessionCount).toBe(0);
    expect(body.total).toBe(0);
  });

  test("OPTIONS returns CORS headers", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/status`, { method: "OPTIONS" });
    expect(res.status).toBe(204);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
    expect(res.headers.get("Access-Control-Allow-Methods")).toContain("GET");
  });

  test("unknown route returns 404", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/nonexistent`);
    expect(res.status).toBe(404);
  });

  test("CORS headers on all JSON responses", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/status`);
    expect(res.headers.get("Access-Control-Allow-Origin")).toBe("*");
  });

  // ─── Single Extension Routes ─────────────────────────────────────────────

  test("GET /api/extensions/:number returns a single extension", async () => {
    startServer();
    // First create an extension via PUT /api/extensions
    await fetch(`${baseUrl}/api/extensions`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify([
        { number: "100", name: "Test", flow: [{ type: "hangup" }] },
        { number: "200", name: "Other", flow: [{ type: "playAudio", src: "a.wav" }] },
      ]),
    });

    const res = await fetch(`${baseUrl}/api/extensions/100`);
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.number).toBe("100");
    expect(body.name).toBe("Test");
    expect(body.flow).toEqual([{ type: "hangup" }]);
  });

  test("GET /api/extensions/:number returns 404 for missing extension", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/extensions/999`);
    expect(res.status).toBe(404);
  });

  test("PUT /api/extensions/:number updates a single extension", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/extensions/300`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: "New Ext", flow: [{ type: "hangup" }] }),
    });

    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.number).toBe("300");
    expect(body.name).toBe("New Ext");

    // Verify via GET
    const getRes = await fetch(`${baseUrl}/api/extensions/300`);
    const getBody = await getRes.json();
    expect(getBody.number).toBe("300");
  });

  test("PUT /api/extensions/:number rejects invalid body", async () => {
    startServer();
    const res = await fetch(`${baseUrl}/api/extensions/300`, {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ name: 42 }),
    });
    expect(res.status).toBe(400);
  });

  // ─── Hangup Route ─────────────────────────────────────────────────────────

  test("POST /api/calls/:id/hangup hangs up an active session", async () => {
    startServer({ hangupResult: true });
    const res = await fetch(`${baseUrl}/api/calls/test-call-1/hangup`, {
      method: "POST",
    });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(body.callId).toBe("test-call-1");
    expect(lastHangupCallId).toBe("test-call-1");
  });

  test("POST /api/calls/:id/hangup returns 404 for unknown call", async () => {
    startServer({ hangupResult: false });
    const res = await fetch(`${baseUrl}/api/calls/nonexistent/hangup`, {
      method: "POST",
    });
    expect(res.status).toBe(404);
  });
});

// ─── WebSocket Tests ────────────────────────────────────────────────────────

describe("WebSocket Events", () => {
  let server: APIServer;
  let eventBus: EventBus;

  afterEach(() => {
    if (server) server.close();
  });

  test("client receives events after connecting", async () => {
    eventBus = createEventBus();
    server = createAPIServer({
      port: 0,
      registrar: mockRegistrar(),
      dialogManager: mockDialogManager(),
      eventBus,
      getFlowConfig: () => undefined,
      setFlowConfig: () => {},
      getActiveSessionCount: () => 0,
      hangupSession: () => false,
      configPath: "/tmp/test.json",
      startedAt: Date.now(),
    });

    const ws = new WebSocket(`ws://localhost:${server.port}/api/events`);
    const messages: SwitchboardEvent[] = [];

    await new Promise<void>((resolve) => {
      ws.onopen = () => resolve();
    });

    ws.onmessage = (e) => {
      messages.push(JSON.parse(e.data as string));
    };

    // Give WebSocket time to set up message handler
    await new Promise((r) => setTimeout(r, 50));

    eventBus.emit("registration", { action: "registered", user: "200" });
    eventBus.emit("call:start", { callId: "test-1" });

    // Wait for messages to arrive
    await new Promise((r) => setTimeout(r, 100));

    ws.close();
    expect(messages.length).toBe(2);
    expect(messages[0].type).toBe("registration");
    expect(messages[1].type).toBe("call:start");
  });

  test("multiple clients each receive broadcast", async () => {
    eventBus = createEventBus();
    server = createAPIServer({
      port: 0,
      registrar: mockRegistrar(),
      dialogManager: mockDialogManager(),
      eventBus,
      getFlowConfig: () => undefined,
      setFlowConfig: () => {},
      getActiveSessionCount: () => 0,
      hangupSession: () => false,
      configPath: "/tmp/test.json",
      startedAt: Date.now(),
    });

    const ws1 = new WebSocket(`ws://localhost:${server.port}/api/events`);
    const ws2 = new WebSocket(`ws://localhost:${server.port}/api/events`);
    const messages1: SwitchboardEvent[] = [];
    const messages2: SwitchboardEvent[] = [];

    await Promise.all([
      new Promise<void>((resolve) => { ws1.onopen = () => resolve(); }),
      new Promise<void>((resolve) => { ws2.onopen = () => resolve(); }),
    ]);

    ws1.onmessage = (e) => messages1.push(JSON.parse(e.data as string));
    ws2.onmessage = (e) => messages2.push(JSON.parse(e.data as string));

    await new Promise((r) => setTimeout(r, 50));

    eventBus.emit("call:dtmf", { digit: "1" });

    await new Promise((r) => setTimeout(r, 100));

    ws1.close();
    ws2.close();
    expect(messages1.length).toBe(1);
    expect(messages2.length).toBe(1);
    expect(messages1[0].data.digit).toBe("1");
  });
});

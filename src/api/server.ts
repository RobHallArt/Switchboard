// HTTP + WebSocket API Server for Switchboard
// Provides REST routes and live event streaming via WebSocket

import type { Server, ServerWebSocket } from "bun";
import type { Registrar } from "../sip/registrar";
import type { DialogManager } from "../sip/dialog";
import type { EventBus, SwitchboardEvent } from "./events";
import type { FlowConfig } from "../call/config";
import { parseFlowConfig } from "../call/config";
import { getAvailableVoices } from "../media/tts";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface APIServerOptions {
  port: number;
  registrar: Registrar;
  dialogManager: DialogManager;
  eventBus: EventBus;
  getFlowConfig: () => FlowConfig | undefined;
  setFlowConfig: (config: FlowConfig | undefined) => void;
  getActiveSessionCount: () => number;
  hangupSession: (callId: string) => boolean;
  configPath: string;
  startedAt: number;
  publicDir?: string;
}

export interface APIServer {
  close(): void;
  readonly port: number;
}

// ─── CORS Headers ───────────────────────────────────────────────────────────

const CORS_HEADERS: Record<string, string> = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "GET, PUT, POST, DELETE, OPTIONS",
  "Access-Control-Allow-Headers": "Content-Type",
};

function json(data: any, status = 200): Response {
  return new Response(JSON.stringify(data), {
    status,
    headers: { "Content-Type": "application/json", ...CORS_HEADERS },
  });
}

// ─── Server Factory ─────────────────────────────────────────────────────────

export function createAPIServer(options: APIServerOptions): APIServer {
  const {
    port,
    registrar,
    dialogManager,
    eventBus,
    getFlowConfig,
    setFlowConfig,
    getActiveSessionCount,
    hangupSession,
    configPath,
    startedAt,
    publicDir,
  } = options;

  const wsClients = new Set<ServerWebSocket<unknown>>();

  // Broadcast all events to WebSocket clients
  const broadcastListener = (event: SwitchboardEvent) => {
    const msg = JSON.stringify(event);
    for (const ws of wsClients) {
      try {
        ws.send(msg);
      } catch {
        // Client disconnected — will be cleaned up on close
      }
    }
  };
  eventBus.onAll(broadcastListener);

  const server: Server = Bun.serve({
    port,
    fetch(req, server) {
      const url = new URL(req.url);
      const { pathname } = url;
      const method = req.method;

      // WebSocket upgrade
      if (pathname === "/api/events") {
        if (server.upgrade(req)) return undefined as any;
        return new Response("WebSocket upgrade failed", { status: 500 });
      }

      // CORS preflight
      if (method === "OPTIONS") {
        return new Response(null, { status: 204, headers: CORS_HEADERS });
      }

      // REST routes
      if (pathname === "/api/status" && method === "GET") {
        return handleGetStatus();
      }
      if (pathname === "/api/registrations" && method === "GET") {
        return handleGetRegistrations();
      }
      if (pathname === "/api/extensions" && method === "GET") {
        return handleGetExtensions();
      }
      if (pathname === "/api/extensions" && method === "PUT") {
        return handlePutExtensions(req);
      }
      if (pathname === "/api/calls" && method === "GET") {
        return handleGetCalls();
      }
      if (pathname === "/api/tts/voices" && method === "GET") {
        return json(getAvailableVoices());
      }

      // POST /api/calls/:id/hangup
      const hangupMatch = pathname.match(/^\/api\/calls\/([^/]+)\/hangup$/);
      if (hangupMatch && method === "POST") {
        return handleHangupCall(decodeURIComponent(hangupMatch[1]));
      }

      // GET/PUT /api/extensions/:number
      const extMatch = pathname.match(/^\/api\/extensions\/([^/]+)$/);
      if (extMatch) {
        const extNumber = decodeURIComponent(extMatch[1]);
        if (method === "GET") return handleGetOneExtension(extNumber);
        if (method === "PUT") return handlePutOneExtension(extNumber, req);
      }

      // Static file serving for UI
      if (publicDir && !pathname.startsWith("/api/")) {
        return serveStaticFile(pathname);
      }

      return json({ error: "Not Found" }, 404);
    },
    websocket: {
      open(ws) {
        wsClients.add(ws);
      },
      close(ws) {
        wsClients.delete(ws);
      },
      message() {
        // Clients don't send messages — this is a broadcast-only stream
      },
    },
  });

  // ─── Route Handlers ─────────────────────────────────────────────────────

  function handleGetStatus(): Response {
    const regs = registrar.getAll();
    const activeCalls = dialogManager.getActiveDialogs();
    const flowSessions = getActiveSessionCount();
    const config = getFlowConfig();

    return json({
      uptime: Math.floor((Date.now() - startedAt) / 1000),
      registrations: regs.length,
      activeCalls: activeCalls.length,
      flowSessions,
      flowExtensions: config ? config.extensions.size : 0,
    });
  }

  function handleGetRegistrations(): Response {
    const regs = registrar.getAll();
    return json(
      regs.map((r) => ({
        user: r.user,
        aor: r.aor,
        contactUri: r.contactUri,
        contactAddress: r.contactAddress,
        contactPort: r.contactPort,
        ttl: Math.max(0, Math.round((r.expires - Date.now()) / 1000)),
        registeredAt: r.registeredAt,
      }))
    );
  }

  function handleGetExtensions(): Response {
    const config = getFlowConfig();
    if (!config) return json([]);

    const extensions: any[] = [];
    for (const ext of config.extensions.values()) {
      const obj: any = { number: ext.number, name: ext.name, flow: ext.flow };
      if (ext.onHangup) obj.onHangup = ext.onHangup;
      extensions.push(obj);
    }
    return json(extensions);
  }

  async function handlePutExtensions(req: Request): Promise<Response> {
    let body: unknown;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }

    let config: FlowConfig;
    try {
      config = parseFlowConfig(body);
    } catch (err: any) {
      return json({ error: err.message }, 400);
    }

    // Save to disk
    try {
      // Convert Map back to array for JSON serialization
      const arr: any[] = [];
      for (const ext of config.extensions.values()) {
        const obj: any = { number: ext.number, name: ext.name, flow: ext.flow };
        if (ext.onHangup) obj.onHangup = ext.onHangup;
        arr.push(obj);
      }
      await Bun.write(configPath, JSON.stringify(arr, null, 2));
    } catch (err: any) {
      return json({ error: `Failed to save: ${err.message}` }, 500);
    }

    // Hot-reload
    setFlowConfig(config);

    const extensions: any[] = [];
    for (const ext of config.extensions.values()) {
      extensions.push({ number: ext.number, name: ext.name });
    }

    return json({ ok: true, extensions });
  }

  function handleGetOneExtension(number: string): Response {
    const config = getFlowConfig();
    if (!config) return json({ error: "No flow config loaded" }, 404);

    const ext = config.extensions.get(number);
    if (!ext) return json({ error: `Extension ${number} not found` }, 404);

    const result: any = { number: ext.number, name: ext.name, flow: ext.flow };
    if (ext.onHangup) result.onHangup = ext.onHangup;
    return json(result);
  }

  async function handlePutOneExtension(number: string, req: Request): Promise<Response> {
    let body: any;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Invalid JSON" }, 400);
    }

    if (!body || typeof body !== "object") {
      return json({ error: "Body must be an object" }, 400);
    }
    if (typeof body.name !== "string") {
      return json({ error: "Missing 'name' string" }, 400);
    }
    if (!Array.isArray(body.flow)) {
      return json({ error: "Missing 'flow' array" }, 400);
    }

    // Get or create config
    let config = getFlowConfig();
    if (!config) {
      config = { extensions: new Map() };
    }

    // Update the extension
    config.extensions.set(number, {
      number,
      name: body.name,
      flow: body.flow,
      onHangup: Array.isArray(body.onHangup) ? body.onHangup : undefined,
    });

    // Save to disk
    try {
      const arr: any[] = [];
      for (const ext of config.extensions.values()) {
        const obj: any = { number: ext.number, name: ext.name, flow: ext.flow };
        if (ext.onHangup) obj.onHangup = ext.onHangup;
        arr.push(obj);
      }
      await Bun.write(configPath, JSON.stringify(arr, null, 2));
    } catch (err: any) {
      return json({ error: `Failed to save: ${err.message}` }, 500);
    }

    // Hot-reload
    setFlowConfig(config);

    const ext = config.extensions.get(number)!;
    const resp: any = { ok: true, number: ext.number, name: ext.name, flow: ext.flow };
    if (ext.onHangup) resp.onHangup = ext.onHangup;
    return json(resp);
  }

  function handleHangupCall(callId: string): Response {
    const hung = hangupSession(callId);
    if (!hung) {
      return json({ error: `Call ${callId} not found` }, 404);
    }
    return json({ ok: true, callId });
  }

  function handleGetCalls(): Response {
    const activeCalls = dialogManager.getActiveDialogs();
    const flowSessionCount = getActiveSessionCount();

    return json({
      proxyCalls: activeCalls.map((d) => ({
        callId: d.callId,
        state: d.state,
        callerUri: d.callerUri,
        calleeUri: d.calleeUri,
        createdAt: d.createdAt,
      })),
      flowSessionCount,
      total: activeCalls.length + flowSessionCount,
    });
  }

  // ─── Static File Serving ──────────────────────────────────────────────────

  function serveStaticFile(pathname: string): Response {
    // Resolve to index.html for SPA routes
    let filePath = pathname === "/" ? "/index.html" : pathname;
    const file = Bun.file(`${publicDir}${filePath}`);

    return file.exists().then((exists) => {
      if (exists) {
        return new Response(file, {
          headers: { ...CORS_HEADERS },
        });
      }
      // SPA fallback: serve index.html for non-file routes
      if (!filePath.includes(".")) {
        const index = Bun.file(`${publicDir}/index.html`);
        return index.exists().then((indexExists) => {
          if (indexExists) return new Response(index, { headers: { ...CORS_HEADERS } });
          return json({ error: "Not Found" }, 404);
        });
      }
      return json({ error: "Not Found" }, 404);
    }) as any;
  }

  // ─── Cleanup ──────────────────────────────────────────────────────────────

  function close(): void {
    eventBus.offAll(broadcastListener);
    for (const ws of wsClients) {
      try { ws.close(); } catch {}
    }
    wsClients.clear();
    server.stop();
  }

  console.log(`[api] HTTP + WebSocket server listening on :${server.port}`);

  return {
    close,
    get port() { return server.port; },
  };
}

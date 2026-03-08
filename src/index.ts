// Switchboard — SIP Server Entry Point
// Wires transport, registrar, dialog manager, and router together

import { createTransport, getLocalIP } from "./sip/transport";
import { createRegistrar } from "./sip/registrar";
import { createDialogManager } from "./sip/dialog";
import { createRouter } from "./sip/router";
import { loadFlowConfig } from "./call/config";
import { createEventBus } from "./api/events";
import { createAPIServer } from "./api/server";
import type { SIPRequest, SIPResponse } from "./sip/parser";
import type { FlowConfig } from "./call/config";

const SIP_PORT = parseInt(process.env.SIP_PORT || "5060", 10);
const API_PORT = parseInt(process.env.API_PORT || "8080", 10);
const CONFIG_PATH = process.env.FLOW_CONFIG || "./config/extensions.json";
const STATUS_INTERVAL = 60_000; // Log status every 60 seconds

async function main() {
  const localIP = getLocalIP();
  console.log(`
╔══════════════════════════════════════════╗
║         Switchboard SIP Server           ║
╠══════════════════════════════════════════╣
║  Address:  ${localIP.padEnd(29)}║
║  SIP Port: ${SIP_PORT.toString().padEnd(29)}║
║  API Port: ${API_PORT.toString().padEnd(29)}║
║  Debug:    ${(process.env.SIP_DEBUG === "1" ? "ON" : "OFF").padEnd(29)}║
╚══════════════════════════════════════════╝
`);

  // Load flow config (optional)
  let flowConfig: FlowConfig | undefined;
  try {
    flowConfig = await loadFlowConfig(CONFIG_PATH);
    console.log(`Loaded ${flowConfig.extensions.size} flow extension(s)`);
  } catch {
    console.log("No flow config — running in pure proxy mode");
  }

  // Create components
  const eventBus = createEventBus();
  const transport = await createTransport({ port: SIP_PORT });
  const registrar = createRegistrar(localIP, eventBus);
  const dialogManager = createDialogManager();
  const router = createRouter(registrar, dialogManager, localIP, SIP_PORT, flowConfig, eventBus);
  const startedAt = Date.now();

  // Create API server
  const apiServer = createAPIServer({
    port: API_PORT,
    registrar,
    dialogManager,
    eventBus,
    getFlowConfig: () => flowConfig,
    setFlowConfig: (config) => {
      flowConfig = config;
      router.setFlowConfig(config);
      if (config) {
        console.log(`[server] Flow config reloaded: ${config.extensions.size} extension(s)`);
      } else {
        console.log("[server] Flow config cleared");
      }
    },
    getActiveSessionCount: () => router.getActiveSessionCount(),
    hangupSession: (callId) => router.hangupSession(callId),
    configPath: CONFIG_PATH,
    startedAt,
    publicDir: "./public",
  });

  // Start cleanup timers
  registrar.startCleanup();
  dialogManager.startCleanup();

  // Register message handler
  transport.onMessage((msg, remote) => {
    if (msg.type === "request") {
      const request = msg as SIPRequest;

      if (request.method === "REGISTER") {
        // REGISTER → registrar
        registrar.handleRegister(request, remote, transport);
      } else {
        // Everything else → router
        router.handleRequest(request, remote, transport);
      }
    } else {
      // Responses → router for forwarding
      const response = msg as SIPResponse;
      router.handleResponse(response, remote, transport);
    }
  });

  // Periodic status logging
  const statusTimer = setInterval(() => {
    const regs = registrar.getAll();
    const calls = dialogManager.getActiveDialogs();
    console.log(
      `[status] ${regs.length} registered phone(s), ${calls.length} active call(s)`
    );
    if (regs.length > 0) {
      for (const reg of regs) {
        const ttl = Math.round((reg.expires - Date.now()) / 1000);
        console.log(`  └─ ${reg.user} @ ${reg.contactUri} (TTL: ${ttl}s)`);
      }
    }
  }, STATUS_INTERVAL);

  console.log(`[server] Listening for SIP on ${localIP}:${SIP_PORT} (UDP)`);
  console.log("[server] Configure phones with:");
  console.log(`  Server: ${localIP}`);
  console.log(`  Port: ${SIP_PORT}`);
  console.log("  Username: 200 (or 201, 202, etc.)");
  console.log("  Password: (leave empty)");
  console.log("  Transport: UDP\n");

  // Handle graceful shutdown
  process.on("SIGINT", () => {
    console.log("\n[server] Shutting down...");
    apiServer.close();
    transport.close();
    registrar.stopCleanup();
    dialogManager.stopCleanup();
    clearInterval(statusTimer);
    process.exit(0);
  });

  process.on("SIGTERM", () => {
    console.log("\n[server] Shutting down...");
    apiServer.close();
    transport.close();
    registrar.stopCleanup();
    dialogManager.stopCleanup();
    clearInterval(statusTimer);
    process.exit(0);
  });
}

main().catch((err) => {
  console.error("[server] Fatal error:", err);
  process.exit(1);
});

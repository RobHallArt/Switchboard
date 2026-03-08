// SIP Registrar — Handles REGISTER requests and stores registrations
// No authentication — designed for trusted LAN / art installation use

import {
  type SIPRequest,
  type SIPResponse,
  getHeader,
  createResponse,
  setHeader,
  parseNameAddr,
  generateTag,
  serializeURI,
} from "./parser";
import type { RemoteInfo, Transport } from "./transport";
import type { EventBus } from "../api/events";

export interface Registration {
  aor: string;         // Address of Record (e.g., "sip:200@192.168.1.100")
  user: string;        // User part only (e.g., "200")
  contactUri: string;  // Where to reach them (e.g., "sip:200@192.168.1.50:5060")
  contactAddress: string; // IP from Contact or packet source
  contactPort: number;    // Port from Contact or packet source
  expires: number;     // Expiry timestamp (Date.now() + seconds*1000)
  registeredAt: number; // When they registered
}

export interface Registrar {
  handleRegister(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport
  ): void;
  lookup(aor: string): Registration | undefined;
  lookupByUser(user: string): Registration | undefined;
  getAll(): Registration[];
  startCleanup(): void;
  stopCleanup(): void;
}

const DEFAULT_EXPIRES = 3600; // 1 hour
const CLEANUP_INTERVAL = 30_000; // 30 seconds

export function createRegistrar(serverHost: string, eventBus?: EventBus): Registrar {
  // Map from AOR → Registration
  const registrations = new Map<string, Registration>();
  let cleanupTimer: ReturnType<typeof setInterval> | null = null;

  function handleRegister(
    request: SIPRequest,
    remote: RemoteInfo,
    transport: Transport
  ): void {
    // Extract AOR from To header
    const toHeader = getHeader(request, "To");
    if (!toHeader) {
      const resp = createResponse(request, 400, "Bad Request");
      transport.send(resp, remote);
      return;
    }

    const toAddr = parseNameAddr(toHeader);
    const aor = serializeURI(toAddr.uri);
    const user = toAddr.uri.user || "";

    // Extract Contact
    const contactHeader = getHeader(request, "Contact");

    // Check for unregister: Contact: * with Expires: 0
    if (contactHeader === "*") {
      const expiresHeader = getHeader(request, "Expires");
      if (expiresHeader === "0") {
        registrations.delete(aor);
        console.log(`[registrar] Unregistered: ${aor} (user: ${user})`);
        eventBus?.emit("registration", { action: "unregistered", user, aor });

        const resp = createResponse(request, 200, "OK");
        addToTag(resp, request);
        transport.send(resp, remote);
        return;
      }
    }

    // Extract expires value
    let expires = DEFAULT_EXPIRES;
    const expiresHeader = getHeader(request, "Expires");
    if (expiresHeader !== undefined) {
      expires = parseInt(expiresHeader, 10);
    } else if (contactHeader) {
      // Check for expires param in Contact header
      const expiresMatch = contactHeader.match(/expires=(\d+)/i);
      if (expiresMatch) {
        expires = parseInt(expiresMatch[1], 10);
      }
    }

    // Unregister if expires is 0
    if (expires === 0) {
      registrations.delete(aor);
      console.log(`[registrar] Unregistered: ${aor} (user: ${user})`);
      eventBus?.emit("registration", { action: "unregistered", user, aor });

      const resp = createResponse(request, 200, "OK");
      addToTag(resp, request);
      transport.send(resp, remote);
      return;
    }

    // Extract contact URI
    // Always use the actual packet source for routing (handles NAT, loopback, etc.)
    // The Contact header URI is stored for SIP-level references, but we route
    // to where the packet actually came from.
    let contactUri: string;
    let contactAddress: string;
    let contactPort: number;

    if (contactHeader) {
      const contactAddr = parseNameAddr(contactHeader);
      contactUri = serializeURI(contactAddr.uri);
    } else {
      contactUri = `sip:${user}@${remote.address}:${remote.port}`;
    }
    // Route to actual packet source — more reliable than Contact header
    contactAddress = remote.address;
    contactPort = remote.port;

    // Store registration
    const registration: Registration = {
      aor,
      user,
      contactUri,
      contactAddress,
      contactPort,
      expires: Date.now() + expires * 1000,
      registeredAt: Date.now(),
    };

    registrations.set(aor, registration);
    console.log(
      `[registrar] Registered: ${user} @ ${contactUri} (expires in ${expires}s)`
    );
    eventBus?.emit("registration", { action: "registered", user, aor, contactUri, expires });

    // Build 200 OK response
    const resp = createResponse(request, 200, "OK");
    addToTag(resp, request);

    // Include Contact header with expires
    setHeader(resp, "Contact", `${contactHeader || `<${contactUri}>`};expires=${expires}`);
    setHeader(resp, "Expires", expires.toString());

    transport.send(resp, remote);
  }

  function lookup(aor: string): Registration | undefined {
    const reg = registrations.get(aor);
    if (reg && reg.expires > Date.now()) {
      return reg;
    }
    // Expired
    if (reg) registrations.delete(aor);
    return undefined;
  }

  function lookupByUser(user: string): Registration | undefined {
    for (const reg of registrations.values()) {
      if (reg.user === user && reg.expires > Date.now()) {
        return reg;
      }
    }
    return undefined;
  }

  function getAll(): Registration[] {
    const now = Date.now();
    const active: Registration[] = [];
    for (const [aor, reg] of registrations) {
      if (reg.expires > now) {
        active.push(reg);
      } else {
        registrations.delete(aor);
      }
    }
    return active;
  }

  function cleanup() {
    const now = Date.now();
    for (const [aor, reg] of registrations) {
      if (reg.expires <= now) {
        console.log(`[registrar] Expired: ${reg.user} (${aor})`);
        registrations.delete(aor);
        eventBus?.emit("registration", { action: "expired", user: reg.user, aor });
      }
    }
  }

  function startCleanup() {
    if (!cleanupTimer) {
      cleanupTimer = setInterval(cleanup, CLEANUP_INTERVAL);
    }
  }

  function stopCleanup() {
    if (cleanupTimer) {
      clearInterval(cleanupTimer);
      cleanupTimer = null;
    }
  }

  return {
    handleRegister,
    lookup,
    lookupByUser,
    getAll,
    startCleanup,
    stopCleanup,
  };
}

/**
 * Add a To tag to the response if the request's To doesn't already have one
 */
function addToTag(resp: SIPResponse, request: SIPRequest): void {
  const toHeader = getHeader(resp, "To");
  if (toHeader && !toHeader.includes(";tag=")) {
    setHeader(resp, "To", `${toHeader};tag=${generateTag()}`);
  }
}

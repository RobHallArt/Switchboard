// SIP Message Parser & Serializer
// RFC 3261 compliant parser for SIP messages

// ─── Types ───────────────────────────────────────────────────────────────────

export interface SIPUri {
  scheme: string;       // "sip" or "sips"
  user?: string;
  host: string;
  port?: number;
  params: Record<string, string | true>;
}

export interface NameAddr {
  displayName?: string;
  uri: SIPUri;
  params: Record<string, string | true>;  // header-level params (e.g. ;tag=xxx)
}

export interface ViaInfo {
  version: string;      // "2.0"
  transport: string;    // "UDP", "TCP", "TLS"
  host: string;
  port?: number;
  params: Record<string, string | true>;  // branch, received, rport, etc.
}

export interface SIPRequest {
  type: "request";
  method: string;
  uri: string;
  version: string;
  headers: Map<string, string[]>;
  body: string;
}

export interface SIPResponse {
  type: "response";
  version: string;
  statusCode: number;
  reasonPhrase: string;
  headers: Map<string, string[]>;
  body: string;
}

export type SIPMessage = SIPRequest | SIPResponse;

// ─── Compact Header Forms (RFC 3261 §7.3.3) ─────────────────────────────────

const COMPACT_HEADERS: Record<string, string> = {
  i: "Call-ID",
  m: "Contact",
  e: "Content-Encoding",
  l: "Content-Length",
  c: "Content-Type",
  f: "From",
  s: "Subject",
  k: "Supported",
  t: "To",
  v: "Via",
};

// Headers that can have comma-separated values (should NOT be split on commas)
const NO_SPLIT_HEADERS = new Set([
  "authorization",
  "www-authenticate",
  "proxy-authenticate",
  "proxy-authorization",
  "date",
  "retry-after",
  "timestamp",
  "warning",
]);

// Canonical header name mapping for case-insensitive normalization
const CANONICAL_HEADERS: Record<string, string> = {
  "call-id": "Call-ID",
  "content-length": "Content-Length",
  "content-type": "Content-Type",
  "cseq": "CSeq",
  "from": "From",
  "to": "To",
  "via": "Via",
  "contact": "Contact",
  "max-forwards": "Max-Forwards",
  "route": "Route",
  "record-route": "Record-Route",
  "expires": "Expires",
  "user-agent": "User-Agent",
  "allow": "Allow",
  "supported": "Supported",
  "accept": "Accept",
  "subject": "Subject",
  "authorization": "Authorization",
  "www-authenticate": "WWW-Authenticate",
  "proxy-authenticate": "Proxy-Authenticate",
  "proxy-authorization": "Proxy-Authorization",
  "content-encoding": "Content-Encoding",
  "content-disposition": "Content-Disposition",
  "min-expires": "Min-Expires",
  "server": "Server",
  "require": "Require",
  "event": "Event",
  "refer-to": "Refer-To",
  "referred-by": "Referred-By",
  "replaces": "Replaces",
  "subscription-state": "Subscription-State",
};

function canonicalizeHeader(name: string): string {
  // Check compact form first
  const compact = COMPACT_HEADERS[name.toLowerCase()];
  if (compact) return compact;

  // Check known canonical forms
  const canonical = CANONICAL_HEADERS[name.toLowerCase()];
  if (canonical) return canonical;

  // Default: capitalize first letter of each dash-separated word
  return name
    .split("-")
    .map((w) => w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    .join("-");
}

// ─── Parser ──────────────────────────────────────────────────────────────────

export function parseSIPMessage(raw: string | Buffer): SIPMessage {
  const text = typeof raw === "string" ? raw : raw.toString("utf-8");

  // Normalize line endings: \r\n or bare \n → \r\n
  const normalized = text.replace(/\r?\n/g, "\r\n");

  // Split header section from body
  const bodyIndex = normalized.indexOf("\r\n\r\n");
  const headerSection =
    bodyIndex >= 0 ? normalized.slice(0, bodyIndex) : normalized;
  const body = bodyIndex >= 0 ? normalized.slice(bodyIndex + 4) : "";

  // Split into lines and unfold header continuations (RFC 3261 §7.3.1)
  const rawLines = headerSection.split("\r\n");
  const lines: string[] = [];
  for (const line of rawLines) {
    if (lines.length > 0 && (line.startsWith(" ") || line.startsWith("\t"))) {
      // Continuation line: append to previous
      lines[lines.length - 1] += " " + line.trim();
    } else {
      lines.push(line);
    }
  }

  if (lines.length === 0) {
    throw new Error("Empty SIP message");
  }

  // Parse start line
  const startLine = lines[0];
  const headers = parseHeaders(lines.slice(1));

  // Detect request vs response
  if (startLine.startsWith("SIP/")) {
    // Response: SIP/2.0 200 OK
    const match = startLine.match(/^(SIP\/\d+\.\d+)\s+(\d+)\s*(.*)/);
    if (!match) throw new Error(`Invalid response line: ${startLine}`);
    return {
      type: "response",
      version: match[1],
      statusCode: parseInt(match[2], 10),
      reasonPhrase: match[3] || "",
      headers,
      body,
    };
  } else {
    // Request: INVITE sip:bob@example.com SIP/2.0
    const match = startLine.match(/^(\S+)\s+(\S+)\s+(SIP\/\d+\.\d+)/);
    if (!match) throw new Error(`Invalid request line: ${startLine}`);
    return {
      type: "request",
      method: match[1],
      uri: match[2],
      version: match[3],
      headers,
      body,
    };
  }
}

function parseHeaders(lines: string[]): Map<string, string[]> {
  const headers = new Map<string, string[]>();

  for (const line of lines) {
    if (!line) continue;

    const colonIdx = line.indexOf(":");
    if (colonIdx < 0) continue;

    const rawName = line.slice(0, colonIdx).trim();
    const value = line.slice(colonIdx + 1).trim();
    const name = canonicalizeHeader(rawName);

    // Some headers support comma-separated multi-values
    const lowerName = name.toLowerCase();
    if (!NO_SPLIT_HEADERS.has(lowerName) && value.includes(",")) {
      // Check if commas are inside angle brackets or quotes (don't split those)
      const values = splitHeaderValues(value);
      for (const v of values) {
        addToMap(headers, name, v.trim());
      }
    } else {
      addToMap(headers, name, value);
    }
  }

  return headers;
}

function splitHeaderValues(value: string): string[] {
  const values: string[] = [];
  let current = "";
  let depth = 0; // angle bracket depth
  let inQuote = false;

  for (let i = 0; i < value.length; i++) {
    const ch = value[i];
    if (ch === '"' && (i === 0 || value[i - 1] !== "\\")) {
      inQuote = !inQuote;
    }
    if (!inQuote) {
      if (ch === "<") depth++;
      if (ch === ">") depth--;
      if (ch === "," && depth === 0) {
        values.push(current);
        current = "";
        continue;
      }
    }
    current += ch;
  }
  if (current) values.push(current);
  return values;
}

function addToMap(map: Map<string, string[]>, key: string, value: string) {
  const existing = map.get(key);
  if (existing) {
    existing.push(value);
  } else {
    map.set(key, [value]);
  }
}

// ─── Serializer ──────────────────────────────────────────────────────────────

export function serializeSIPMessage(msg: SIPMessage): Buffer {
  let startLine: string;

  if (msg.type === "request") {
    startLine = `${msg.method} ${msg.uri} ${msg.version}`;
  } else {
    startLine = `${msg.version} ${msg.statusCode} ${msg.reasonPhrase}`;
  }

  let result = startLine + "\r\n";

  for (const [name, values] of msg.headers) {
    for (const value of values) {
      result += `${name}: ${value}\r\n`;
    }
  }

  result += "\r\n";
  result += msg.body;

  return Buffer.from(result, "utf-8");
}

// ─── Header Accessors ────────────────────────────────────────────────────────

export function getHeader(msg: SIPMessage, name: string): string | undefined {
  const canonical = canonicalizeHeader(name);
  const values = msg.headers.get(canonical);
  return values?.[0];
}

export function getHeaders(msg: SIPMessage, name: string): string[] {
  const canonical = canonicalizeHeader(name);
  return msg.headers.get(canonical) || [];
}

export function setHeader(
  msg: SIPMessage,
  name: string,
  value: string
): void {
  const canonical = canonicalizeHeader(name);
  msg.headers.set(canonical, [value]);
}

export function addHeader(
  msg: SIPMessage,
  name: string,
  value: string
): void {
  const canonical = canonicalizeHeader(name);
  const existing = msg.headers.get(canonical);
  if (existing) {
    existing.push(value);
  } else {
    msg.headers.set(canonical, [value]);
  }
}

export function removeHeader(msg: SIPMessage, name: string): void {
  const canonical = canonicalizeHeader(name);
  msg.headers.delete(canonical);
}

/**
 * Prepend a header value to the FRONT of the header list (used for Via)
 */
export function prependHeader(
  msg: SIPMessage,
  name: string,
  value: string
): void {
  const canonical = canonicalizeHeader(name);
  const existing = msg.headers.get(canonical);
  if (existing) {
    existing.unshift(value);
  } else {
    msg.headers.set(canonical, [value]);
  }
}

// ─── Via Parser ──────────────────────────────────────────────────────────────

export function parseVia(header: string): ViaInfo {
  // Format: SIP/2.0/UDP 192.168.1.100:5060;branch=z9hG4bK-xxx;rport
  const match = header.match(
    /^SIP\/(\d+\.\d+)\/(UDP|TCP|TLS|WS|WSS)\s+([^;,\s]+)(.*)/i
  );
  if (!match) throw new Error(`Invalid Via header: ${header}`);

  const version = match[1];
  const transport = match[2].toUpperCase();
  const hostPort = match[3];
  const paramStr = match[4];

  let host: string;
  let port: number | undefined;

  // Handle IPv6 in brackets
  if (hostPort.startsWith("[")) {
    const bracketEnd = hostPort.indexOf("]");
    host = hostPort.slice(0, bracketEnd + 1);
    const rest = hostPort.slice(bracketEnd + 1);
    if (rest.startsWith(":")) {
      port = parseInt(rest.slice(1), 10);
    }
  } else {
    const parts = hostPort.split(":");
    host = parts[0];
    if (parts.length > 1) {
      port = parseInt(parts[1], 10);
    }
  }

  const params = parseParams(paramStr);

  return { version, transport, host, port, params };
}

export function serializeVia(via: ViaInfo): string {
  let result = `SIP/${via.version}/${via.transport} ${via.host}`;
  if (via.port) result += `:${via.port}`;
  result += serializeParams(via.params);
  return result;
}

// ─── Name-Addr Parser ────────────────────────────────────────────────────────

export function parseNameAddr(header: string): NameAddr {
  let displayName: string | undefined;
  let uriStr: string;
  let paramStr: string;

  const trimmed = header.trim();

  // Case 1: "Display Name" <sip:user@host>;tag=xxx
  // Case 2: <sip:user@host>;tag=xxx
  // Case 3: sip:user@host;tag=xxx (bare URI)

  const quotedMatch = trimmed.match(/^"([^"]*)"?\s*<([^>]+)>(.*)/);
  if (quotedMatch) {
    displayName = quotedMatch[1];
    uriStr = quotedMatch[2];
    paramStr = quotedMatch[3];
  } else {
    const angleMatch = trimmed.match(/^([^<]*)<([^>]+)>(.*)/);
    if (angleMatch) {
      displayName = angleMatch[1].trim() || undefined;
      uriStr = angleMatch[2];
      paramStr = angleMatch[3];
    } else {
      // Bare URI: sip:user@host;tag=xxx
      // Need to separate URI params from header params
      // Header params come after the URI, separated by semicolons
      // The tricky part: URI can have params too, but tag= is a header param
      // Simple heuristic: split on well-known header params
      const tagIdx = trimmed.indexOf(";tag=");
      if (tagIdx >= 0) {
        uriStr = trimmed.slice(0, tagIdx);
        paramStr = trimmed.slice(tagIdx);
      } else {
        uriStr = trimmed;
        paramStr = "";
      }
    }
  }

  const uri = parseURI(uriStr);
  const params = parseParams(paramStr);

  return { displayName, uri, params };
}

export function serializeNameAddr(na: NameAddr): string {
  let result = "";
  if (na.displayName) {
    result += `"${na.displayName}" `;
  }
  result += `<${serializeURI(na.uri)}>`;
  result += serializeParams(na.params);
  return result;
}

// ─── URI Parser ──────────────────────────────────────────────────────────────

export function parseURI(uri: string): SIPUri {
  const trimmed = uri.trim();

  // sip:user@host:port;param=val or sip:host:port;param=val
  const schemeMatch = trimmed.match(/^(sips?):(.+)/i);
  if (!schemeMatch) throw new Error(`Invalid SIP URI: ${uri}`);

  const scheme = schemeMatch[1].toLowerCase();
  let rest = schemeMatch[2];

  let user: string | undefined;

  // Check for user@host
  const atIdx = rest.indexOf("@");
  if (atIdx >= 0) {
    user = rest.slice(0, atIdx);
    rest = rest.slice(atIdx + 1);
  }

  // Split host:port from params
  const semiIdx = rest.indexOf(";");
  const hostPort = semiIdx >= 0 ? rest.slice(0, semiIdx) : rest;
  const paramStr = semiIdx >= 0 ? rest.slice(semiIdx) : "";

  let host: string;
  let port: number | undefined;

  if (hostPort.startsWith("[")) {
    // IPv6
    const bracketEnd = hostPort.indexOf("]");
    host = hostPort.slice(0, bracketEnd + 1);
    const afterBracket = hostPort.slice(bracketEnd + 1);
    if (afterBracket.startsWith(":")) {
      port = parseInt(afterBracket.slice(1), 10);
    }
  } else {
    const parts = hostPort.split(":");
    host = parts[0];
    if (parts.length > 1) {
      port = parseInt(parts[1], 10);
    }
  }

  const params = parseParams(paramStr);

  return { scheme, user, host, port, params };
}

export function serializeURI(uri: SIPUri): string {
  let result = `${uri.scheme}:`;
  if (uri.user) result += `${uri.user}@`;
  result += uri.host;
  if (uri.port) result += `:${uri.port}`;
  result += serializeParams(uri.params);
  return result;
}

// ─── Parameter Helpers ───────────────────────────────────────────────────────

function parseParams(paramStr: string): Record<string, string | true> {
  const params: Record<string, string | true> = {};
  if (!paramStr) return params;

  // Split on semicolons that are not inside angle brackets or quotes
  const parts = paramStr.split(";");
  for (const part of parts) {
    const trimmed = part.trim();
    if (!trimmed) continue;

    const eqIdx = trimmed.indexOf("=");
    if (eqIdx >= 0) {
      const key = trimmed.slice(0, eqIdx).toLowerCase();
      let value = trimmed.slice(eqIdx + 1);
      // Remove surrounding quotes
      if (value.startsWith('"') && value.endsWith('"')) {
        value = value.slice(1, -1);
      }
      params[key] = value;
    } else {
      params[trimmed.toLowerCase()] = true;
    }
  }
  return params;
}

function serializeParams(params: Record<string, string | true>): string {
  let result = "";
  for (const [key, value] of Object.entries(params)) {
    if (value === true) {
      result += `;${key}`;
    } else {
      result += `;${key}=${value}`;
    }
  }
  return result;
}

// ─── Response Builder ────────────────────────────────────────────────────────

export function createResponse(
  request: SIPRequest,
  statusCode: number,
  reasonPhrase: string
): SIPResponse {
  const response: SIPResponse = {
    type: "response",
    version: request.version,
    statusCode,
    reasonPhrase,
    headers: new Map(),
    body: "",
  };

  // Copy mandatory headers from request (RFC 3261 §8.2.6.2)
  const copyHeaders = ["Via", "From", "To", "Call-ID", "CSeq"];
  for (const name of copyHeaders) {
    const values = getHeaders(request, name);
    if (values.length > 0) {
      response.headers.set(canonicalizeHeader(name), [...values]);
    }
  }

  // Add Content-Length: 0
  setHeader(response, "Content-Length", "0");

  return response;
}

// ─── ID Generators ───────────────────────────────────────────────────────────

export function generateBranch(): string {
  // Must start with z9hG4bK per RFC 3261 §8.1.1.7
  return "z9hG4bK-" + randomHex(12);
}

export function generateTag(): string {
  return randomHex(8);
}

export function generateCallId(): string {
  return randomHex(16);
}

function randomHex(bytes: number): string {
  const buf = new Uint8Array(bytes);
  crypto.getRandomValues(buf);
  return Array.from(buf)
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

// ─── Deep Clone Utility ─────────────────────────────────────────────────────

export function cloneMessage(msg: SIPMessage): SIPMessage {
  const headers = new Map<string, string[]>();
  for (const [k, v] of msg.headers) {
    headers.set(k, [...v]);
  }
  return { ...msg, headers } as SIPMessage;
}

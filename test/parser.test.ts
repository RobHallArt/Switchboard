import { describe, test, expect } from "bun:test";
import {
  parseSIPMessage,
  serializeSIPMessage,
  getHeader,
  getHeaders,
  setHeader,
  addHeader,
  removeHeader,
  prependHeader,
  parseVia,
  serializeVia,
  parseNameAddr,
  serializeNameAddr,
  parseURI,
  serializeURI,
  createResponse,
  generateBranch,
  generateTag,
  generateCallId,
  type SIPRequest,
  type SIPResponse,
} from "../src/sip/parser";

// ─── Test Messages ───────────────────────────────────────────────────────────

const REGISTER_MSG = [
  "REGISTER sip:192.168.1.100 SIP/2.0",
  "Via: SIP/2.0/UDP 192.168.1.50:5060;branch=z9hG4bK-abc123;rport",
  "Max-Forwards: 70",
  "From: <sip:200@192.168.1.100>;tag=as1234",
  "To: <sip:200@192.168.1.100>",
  "Call-ID: reg-call-id-001@192.168.1.50",
  "CSeq: 1 REGISTER",
  "Contact: <sip:200@192.168.1.50:5060>",
  "Expires: 3600",
  "Content-Length: 0",
  "",
  "",
].join("\r\n");

const INVITE_MSG = [
  "INVITE sip:201@192.168.1.100 SIP/2.0",
  "Via: SIP/2.0/UDP 192.168.1.50:5060;branch=z9hG4bK-inv456;rport",
  "Max-Forwards: 70",
  "From: \"Alice\" <sip:200@192.168.1.100>;tag=from-tag-1",
  "To: <sip:201@192.168.1.100>",
  "Call-ID: invite-call-id-001@192.168.1.50",
  "CSeq: 1 INVITE",
  "Contact: <sip:200@192.168.1.50:5060>",
  "Content-Type: application/sdp",
  "Content-Length: 150",
  "",
  "v=0\r\n" +
    "o=- 123456 654321 IN IP4 192.168.1.50\r\n" +
    "s=-\r\n" +
    "c=IN IP4 192.168.1.50\r\n" +
    "t=0 0\r\n" +
    "m=audio 8000 RTP/AVP 0 8 101\r\n" +
    "a=rtpmap:0 PCMU/8000\r\n" +
    "a=rtpmap:101 telephone-event/8000",
].join("\r\n");

const OK_200_MSG = [
  "SIP/2.0 200 OK",
  "Via: SIP/2.0/UDP 192.168.1.50:5060;branch=z9hG4bK-abc123;rport;received=192.168.1.50",
  "From: <sip:200@192.168.1.100>;tag=as1234",
  "To: <sip:200@192.168.1.100>;tag=resp-tag",
  "Call-ID: reg-call-id-001@192.168.1.50",
  "CSeq: 1 REGISTER",
  "Contact: <sip:200@192.168.1.50:5060>;expires=3600",
  "Content-Length: 0",
  "",
  "",
].join("\r\n");

const BYE_MSG = [
  "BYE sip:200@192.168.1.50:5060 SIP/2.0",
  "Via: SIP/2.0/UDP 192.168.1.60:5060;branch=z9hG4bK-bye789",
  "Max-Forwards: 70",
  "From: <sip:201@192.168.1.100>;tag=bye-from",
  "To: <sip:200@192.168.1.100>;tag=bye-to",
  "Call-ID: call-to-bye@192.168.1.60",
  "CSeq: 2 BYE",
  "Content-Length: 0",
  "",
  "",
].join("\r\n");

const COMPACT_MSG = [
  "REGISTER sip:192.168.1.100 SIP/2.0",
  "v: SIP/2.0/UDP 192.168.1.50:5060;branch=z9hG4bK-compact",
  "f: <sip:200@192.168.1.100>;tag=ctag",
  "t: <sip:200@192.168.1.100>",
  "i: compact-call-id@192.168.1.50",
  "CSeq: 1 REGISTER",
  "m: <sip:200@192.168.1.50:5060>",
  "l: 0",
  "",
  "",
].join("\r\n");

// ─── Parsing Tests ───────────────────────────────────────────────────────────

describe("parseSIPMessage", () => {
  test("parses REGISTER request", () => {
    const msg = parseSIPMessage(REGISTER_MSG);
    expect(msg.type).toBe("request");
    const req = msg as SIPRequest;
    expect(req.method).toBe("REGISTER");
    expect(req.uri).toBe("sip:192.168.1.100");
    expect(req.version).toBe("SIP/2.0");
    expect(getHeader(msg, "CSeq")).toBe("1 REGISTER");
    expect(getHeader(msg, "Expires")).toBe("3600");
    expect(getHeader(msg, "Contact")).toBe("<sip:200@192.168.1.50:5060>");
    expect(msg.body).toBe("");
  });

  test("parses INVITE request with SDP body", () => {
    const msg = parseSIPMessage(INVITE_MSG);
    expect(msg.type).toBe("request");
    const req = msg as SIPRequest;
    expect(req.method).toBe("INVITE");
    expect(req.uri).toBe("sip:201@192.168.1.100");
    expect(getHeader(msg, "Content-Type")).toBe("application/sdp");
    expect(msg.body).toContain("v=0");
    expect(msg.body).toContain("m=audio");
    expect(msg.body).toContain("PCMU/8000");
  });

  test("parses 200 OK response", () => {
    const msg = parseSIPMessage(OK_200_MSG);
    expect(msg.type).toBe("response");
    const resp = msg as SIPResponse;
    expect(resp.statusCode).toBe(200);
    expect(resp.reasonPhrase).toBe("OK");
    expect(resp.version).toBe("SIP/2.0");
    expect(getHeader(msg, "Call-ID")).toBe("reg-call-id-001@192.168.1.50");
  });

  test("parses BYE request", () => {
    const msg = parseSIPMessage(BYE_MSG);
    expect(msg.type).toBe("request");
    const req = msg as SIPRequest;
    expect(req.method).toBe("BYE");
    expect(getHeader(msg, "CSeq")).toBe("2 BYE");
  });

  test("handles compact header forms", () => {
    const msg = parseSIPMessage(COMPACT_MSG);
    // Compact forms should be normalized to full names
    expect(getHeader(msg, "Via")).toBe(
      "SIP/2.0/UDP 192.168.1.50:5060;branch=z9hG4bK-compact"
    );
    expect(getHeader(msg, "From")).toContain("sip:200@192.168.1.100");
    expect(getHeader(msg, "To")).toContain("sip:200@192.168.1.100");
    expect(getHeader(msg, "Call-ID")).toBe("compact-call-id@192.168.1.50");
    expect(getHeader(msg, "Contact")).toBe("<sip:200@192.168.1.50:5060>");
    expect(getHeader(msg, "Content-Length")).toBe("0");
  });

  test("handles bare \\n line endings", () => {
    const bareNewlines = REGISTER_MSG.replace(/\r\n/g, "\n");
    const msg = parseSIPMessage(bareNewlines);
    expect(msg.type).toBe("request");
    expect((msg as SIPRequest).method).toBe("REGISTER");
    expect(getHeader(msg, "CSeq")).toBe("1 REGISTER");
  });

  test("handles header line folding", () => {
    const folded = [
      "REGISTER sip:192.168.1.100 SIP/2.0",
      "Via: SIP/2.0/UDP",
      "  192.168.1.50:5060;branch=z9hG4bK-fold",
      "From: <sip:200@192.168.1.100>;tag=ftag",
      "To: <sip:200@192.168.1.100>",
      "Call-ID: fold-test@192.168.1.50",
      "CSeq: 1 REGISTER",
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n");

    const msg = parseSIPMessage(folded);
    const via = getHeader(msg, "Via")!;
    expect(via).toContain("192.168.1.50:5060");
    expect(via).toContain("branch=z9hG4bK-fold");
  });

  test("handles Buffer input", () => {
    const buf = Buffer.from(REGISTER_MSG, "utf-8");
    const msg = parseSIPMessage(buf);
    expect(msg.type).toBe("request");
    expect((msg as SIPRequest).method).toBe("REGISTER");
  });

  test("throws on empty message", () => {
    expect(() => parseSIPMessage("")).toThrow();
  });
});

// ─── Header Accessor Tests ──────────────────────────────────────────────────

describe("header accessors", () => {
  test("getHeader is case-insensitive", () => {
    const msg = parseSIPMessage(REGISTER_MSG);
    expect(getHeader(msg, "call-id")).toBe(getHeader(msg, "Call-ID"));
    expect(getHeader(msg, "CALL-ID")).toBe(getHeader(msg, "Call-ID"));
    expect(getHeader(msg, "via")).toBe(getHeader(msg, "Via"));
  });

  test("getHeaders returns all values", () => {
    const msg = parseSIPMessage(REGISTER_MSG);
    const vias = getHeaders(msg, "Via");
    expect(vias.length).toBe(1);
  });

  test("setHeader replaces value", () => {
    const msg = parseSIPMessage(REGISTER_MSG);
    setHeader(msg, "Expires", "7200");
    expect(getHeader(msg, "Expires")).toBe("7200");
  });

  test("addHeader appends value", () => {
    const msg = parseSIPMessage(REGISTER_MSG);
    addHeader(msg, "Via", "SIP/2.0/UDP 10.0.0.1:5060;branch=z9hG4bK-extra");
    const vias = getHeaders(msg, "Via");
    expect(vias.length).toBe(2);
  });

  test("removeHeader removes header entirely", () => {
    const msg = parseSIPMessage(REGISTER_MSG);
    removeHeader(msg, "Expires");
    expect(getHeader(msg, "Expires")).toBeUndefined();
  });

  test("prependHeader inserts at front", () => {
    const msg = parseSIPMessage(REGISTER_MSG);
    prependHeader(msg, "Via", "SIP/2.0/UDP 10.0.0.1:5060;branch=z9hG4bK-top");
    const vias = getHeaders(msg, "Via");
    expect(vias[0]).toContain("10.0.0.1");
  });
});

// ─── Serialization Tests ────────────────────────────────────────────────────

describe("serializeSIPMessage", () => {
  test("round-trip: parse → serialize → parse produces identical message", () => {
    const original = parseSIPMessage(REGISTER_MSG);
    const serialized = serializeSIPMessage(original);
    const reparsed = parseSIPMessage(serialized);

    expect(reparsed.type).toBe(original.type);
    if (reparsed.type === "request" && original.type === "request") {
      expect(reparsed.method).toBe(original.method);
      expect(reparsed.uri).toBe(original.uri);
    }
    expect(getHeader(reparsed, "Call-ID")).toBe(getHeader(original, "Call-ID"));
    expect(getHeader(reparsed, "From")).toBe(getHeader(original, "From"));
    expect(getHeader(reparsed, "To")).toBe(getHeader(original, "To"));
    expect(getHeader(reparsed, "CSeq")).toBe(getHeader(original, "CSeq"));
  });

  test("round-trip for response", () => {
    const original = parseSIPMessage(OK_200_MSG);
    const serialized = serializeSIPMessage(original);
    const reparsed = parseSIPMessage(serialized);

    expect(reparsed.type).toBe("response");
    if (reparsed.type === "response" && original.type === "response") {
      expect(reparsed.statusCode).toBe(original.statusCode);
      expect(reparsed.reasonPhrase).toBe(original.reasonPhrase);
    }
  });

  test("round-trip for INVITE with body", () => {
    const original = parseSIPMessage(INVITE_MSG);
    const serialized = serializeSIPMessage(original);
    const reparsed = parseSIPMessage(serialized);

    expect(reparsed.body).toBe(original.body);
    expect(getHeader(reparsed, "Content-Type")).toBe("application/sdp");
  });

  test("serialized request has correct format", () => {
    const msg = parseSIPMessage(REGISTER_MSG);
    const text = serializeSIPMessage(msg).toString("utf-8");
    expect(text.startsWith("REGISTER sip:192.168.1.100 SIP/2.0\r\n")).toBe(
      true
    );
    expect(text).toContain("\r\n\r\n");
  });

  test("serialized response has correct format", () => {
    const msg = parseSIPMessage(OK_200_MSG);
    const text = serializeSIPMessage(msg).toString("utf-8");
    expect(text.startsWith("SIP/2.0 200 OK\r\n")).toBe(true);
  });
});

// ─── Via Parser Tests ────────────────────────────────────────────────────────

describe("parseVia", () => {
  test("parses basic Via header", () => {
    const via = parseVia(
      "SIP/2.0/UDP 192.168.1.50:5060;branch=z9hG4bK-abc123"
    );
    expect(via.version).toBe("2.0");
    expect(via.transport).toBe("UDP");
    expect(via.host).toBe("192.168.1.50");
    expect(via.port).toBe(5060);
    expect(via.params["branch"]).toBe("z9hG4bK-abc123");
  });

  test("parses Via with rport flag", () => {
    const via = parseVia(
      "SIP/2.0/UDP 192.168.1.50:5060;branch=z9hG4bK-abc123;rport"
    );
    expect(via.params["rport"]).toBe(true);
    expect(via.params["branch"]).toBe("z9hG4bK-abc123");
  });

  test("parses Via with received and rport value", () => {
    const via = parseVia(
      "SIP/2.0/UDP 192.168.1.50:5060;branch=z9hG4bK-abc123;received=10.0.0.1;rport=12345"
    );
    expect(via.params["received"]).toBe("10.0.0.1");
    expect(via.params["rport"]).toBe("12345");
  });

  test("parses Via without port", () => {
    const via = parseVia(
      "SIP/2.0/UDP 192.168.1.50;branch=z9hG4bK-noport"
    );
    expect(via.host).toBe("192.168.1.50");
    expect(via.port).toBeUndefined();
  });

  test("parses TCP transport", () => {
    const via = parseVia(
      "SIP/2.0/TCP 192.168.1.50:5060;branch=z9hG4bK-tcp"
    );
    expect(via.transport).toBe("TCP");
  });

  test("round-trip: parseVia → serializeVia", () => {
    const original = "SIP/2.0/UDP 192.168.1.50:5060;branch=z9hG4bK-rt";
    const via = parseVia(original);
    const serialized = serializeVia(via);
    expect(serialized).toBe(original);
  });
});

// ─── NameAddr Parser Tests ───────────────────────────────────────────────────

describe("parseNameAddr", () => {
  test("parses quoted display name with angle brackets", () => {
    const na = parseNameAddr('"Alice" <sip:200@192.168.1.100>;tag=abc123');
    expect(na.displayName).toBe("Alice");
    expect(na.uri.user).toBe("200");
    expect(na.uri.host).toBe("192.168.1.100");
    expect(na.params["tag"]).toBe("abc123");
  });

  test("parses angle brackets without display name", () => {
    const na = parseNameAddr("<sip:200@192.168.1.100>;tag=xyz789");
    expect(na.displayName).toBeUndefined();
    expect(na.uri.user).toBe("200");
    expect(na.params["tag"]).toBe("xyz789");
  });

  test("parses bare URI", () => {
    const na = parseNameAddr("sip:200@192.168.1.100");
    expect(na.displayName).toBeUndefined();
    expect(na.uri.user).toBe("200");
    expect(na.uri.host).toBe("192.168.1.100");
  });

  test("parses bare URI with tag", () => {
    const na = parseNameAddr("sip:200@192.168.1.100;tag=bare-tag");
    expect(na.uri.user).toBe("200");
    expect(na.params["tag"]).toBe("bare-tag");
  });

  test("parses unquoted display name", () => {
    const na = parseNameAddr("Alice <sip:200@192.168.1.100>;tag=t1");
    expect(na.displayName).toBe("Alice");
    expect(na.uri.user).toBe("200");
    expect(na.params["tag"]).toBe("t1");
  });

  test("parses URI with port", () => {
    const na = parseNameAddr("<sip:200@192.168.1.100:5060>;tag=port-tag");
    expect(na.uri.port).toBe(5060);
  });

  test("round-trip: parseNameAddr → serializeNameAddr", () => {
    const original = '"Bob" <sip:201@192.168.1.100>;tag=round-trip';
    const na = parseNameAddr(original);
    const serialized = serializeNameAddr(na);
    const reparsed = parseNameAddr(serialized);
    expect(reparsed.displayName).toBe(na.displayName);
    expect(reparsed.uri.user).toBe(na.uri.user);
    expect(reparsed.params["tag"]).toBe(na.params["tag"]);
  });
});

// ─── URI Parser Tests ────────────────────────────────────────────────────────

describe("parseURI", () => {
  test("parses user@host URI", () => {
    const uri = parseURI("sip:200@192.168.1.100");
    expect(uri.scheme).toBe("sip");
    expect(uri.user).toBe("200");
    expect(uri.host).toBe("192.168.1.100");
    expect(uri.port).toBeUndefined();
  });

  test("parses user@host:port URI", () => {
    const uri = parseURI("sip:200@192.168.1.100:5060");
    expect(uri.port).toBe(5060);
  });

  test("parses host-only URI (no user)", () => {
    const uri = parseURI("sip:192.168.1.100");
    expect(uri.user).toBeUndefined();
    expect(uri.host).toBe("192.168.1.100");
  });

  test("parses sips scheme", () => {
    const uri = parseURI("sips:alice@example.com");
    expect(uri.scheme).toBe("sips");
    expect(uri.user).toBe("alice");
    expect(uri.host).toBe("example.com");
  });

  test("parses URI with params", () => {
    const uri = parseURI("sip:192.168.1.100;lr;transport=udp");
    expect(uri.params["lr"]).toBe(true);
    expect(uri.params["transport"]).toBe("udp");
  });

  test("round-trip: parseURI → serializeURI", () => {
    const original = "sip:200@192.168.1.100:5060";
    const uri = parseURI(original);
    const serialized = serializeURI(uri);
    expect(serialized).toBe(original);
  });
});

// ─── createResponse Tests ────────────────────────────────────────────────────

describe("createResponse", () => {
  test("creates 200 OK from REGISTER request", () => {
    const req = parseSIPMessage(REGISTER_MSG) as SIPRequest;
    const resp = createResponse(req, 200, "OK");

    expect(resp.type).toBe("response");
    expect(resp.statusCode).toBe(200);
    expect(resp.reasonPhrase).toBe("OK");

    // Must copy Via, From, To, Call-ID, CSeq
    expect(getHeader(resp, "Via")).toBe(getHeader(req, "Via"));
    expect(getHeader(resp, "From")).toBe(getHeader(req, "From"));
    expect(getHeader(resp, "To")).toBe(getHeader(req, "To"));
    expect(getHeader(resp, "Call-ID")).toBe(getHeader(req, "Call-ID"));
    expect(getHeader(resp, "CSeq")).toBe(getHeader(req, "CSeq"));
    expect(getHeader(resp, "Content-Length")).toBe("0");
  });

  test("creates 404 Not Found", () => {
    const req = parseSIPMessage(INVITE_MSG) as SIPRequest;
    const resp = createResponse(req, 404, "Not Found");
    expect(resp.statusCode).toBe(404);
    expect(resp.reasonPhrase).toBe("Not Found");
  });

  test("creates 100 Trying", () => {
    const req = parseSIPMessage(INVITE_MSG) as SIPRequest;
    const resp = createResponse(req, 100, "Trying");
    expect(resp.statusCode).toBe(100);
  });
});

// ─── ID Generator Tests ─────────────────────────────────────────────────────

describe("ID generators", () => {
  test("generateBranch starts with magic cookie", () => {
    const branch = generateBranch();
    expect(branch.startsWith("z9hG4bK-")).toBe(true);
    expect(branch.length).toBeGreaterThan(8);
  });

  test("generateBranch produces unique values", () => {
    const branches = new Set(Array.from({ length: 100 }, () => generateBranch()));
    expect(branches.size).toBe(100);
  });

  test("generateTag produces non-empty string", () => {
    const tag = generateTag();
    expect(tag.length).toBeGreaterThan(0);
  });

  test("generateCallId produces non-empty string", () => {
    const callId = generateCallId();
    expect(callId.length).toBeGreaterThan(0);
  });
});

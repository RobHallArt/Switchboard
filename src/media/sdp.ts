// SDP Parser, Generator & Codec Negotiation
// Handles Session Description Protocol for SIP media negotiation

// ─── Types ──────────────────────────────────────────────────────────────────

export interface SDPCodec {
  payloadType: number;
  name: string;
  clockRate: number;
}

export interface SDPInfo {
  /** Connection IP address */
  ip: string;
  /** Media port */
  port: number;
  /** Available codecs */
  codecs: SDPCodec[];
  /** Payload type for RFC 2833 telephone-event, if present */
  telephoneEvent?: number;
}

// ─── Static Codec Table (RFC 3551) ──────────────────────────────────────────

const STATIC_CODECS: Record<number, { name: string; clockRate: number }> = {
  0: { name: "PCMU", clockRate: 8000 },
  3: { name: "GSM", clockRate: 8000 },
  4: { name: "G723", clockRate: 8000 },
  5: { name: "DVI4", clockRate: 8000 },
  6: { name: "DVI4", clockRate: 16000 },
  7: { name: "LPC", clockRate: 8000 },
  8: { name: "PCMA", clockRate: 8000 },
  9: { name: "G722", clockRate: 8000 },
  10: { name: "L16", clockRate: 44100 },
  11: { name: "L16", clockRate: 44100 },
  12: { name: "QCELP", clockRate: 8000 },
  13: { name: "CN", clockRate: 8000 },
  14: { name: "MPA", clockRate: 90000 },
  15: { name: "G728", clockRate: 8000 },
  18: { name: "G729", clockRate: 8000 },
};

// ─── Parsing ────────────────────────────────────────────────────────────────

/**
 * Parse an SDP body into structured SDPInfo.
 *
 * Extracts connection address (c=), audio media line (m=audio),
 * codec mappings (a=rtpmap:), and telephone-event support.
 * Falls back to RFC 3551 static codec table for well-known payload types
 * that lack explicit rtpmap lines.
 */
export function parseSDP(body: string): SDPInfo {
  const lines = body.split(/\r?\n/);

  let sessionIP = "";
  let mediaIP = "";
  let port = 0;
  const payloadTypes: number[] = [];
  const rtpmapCodecs = new Map<number, SDPCodec>();
  let telephoneEvent: number | undefined;
  let inAudioSection = false;

  for (const line of lines) {
    // Session-level connection
    if (line.startsWith("c=") && !inAudioSection) {
      const match = line.match(/c=IN\s+IP4\s+(\S+)/);
      if (match) sessionIP = match[1];
      continue;
    }

    // Media line — we only care about audio
    if (line.startsWith("m=")) {
      if (line.startsWith("m=audio")) {
        inAudioSection = true;
        const parts = line.split(/\s+/);
        // m=audio <port> RTP/AVP <pt> <pt> ...
        port = parseInt(parts[1], 10);
        for (let i = 3; i < parts.length; i++) {
          const pt = parseInt(parts[i], 10);
          if (!isNaN(pt)) payloadTypes.push(pt);
        }
      } else {
        // Hit a non-audio media section, stop processing
        if (inAudioSection) break;
      }
      continue;
    }

    // Media-level connection (overrides session-level)
    if (line.startsWith("c=") && inAudioSection) {
      const match = line.match(/c=IN\s+IP4\s+(\S+)/);
      if (match) mediaIP = match[1];
      continue;
    }

    // rtpmap attribute
    if (line.startsWith("a=rtpmap:") && inAudioSection) {
      // a=rtpmap:<pt> <name>/<clockRate>
      const match = line.match(/a=rtpmap:(\d+)\s+(\S+)\/(\d+)/);
      if (match) {
        const pt = parseInt(match[1], 10);
        const name = match[2];
        const clockRate = parseInt(match[3], 10);

        if (name.toLowerCase() === "telephone-event") {
          telephoneEvent = pt;
        } else {
          rtpmapCodecs.set(pt, { payloadType: pt, name, clockRate });
        }
      }
      continue;
    }
  }

  // Build codec list: prefer explicit rtpmap, fall back to static table
  const codecs: SDPCodec[] = [];
  for (const pt of payloadTypes) {
    if (pt === telephoneEvent) continue;

    if (rtpmapCodecs.has(pt)) {
      codecs.push(rtpmapCodecs.get(pt)!);
    } else if (STATIC_CODECS[pt]) {
      codecs.push({
        payloadType: pt,
        name: STATIC_CODECS[pt].name,
        clockRate: STATIC_CODECS[pt].clockRate,
      });
    } else {
      // Unknown dynamic codec without rtpmap — include with unknown name
      codecs.push({ payloadType: pt, name: `unknown-${pt}`, clockRate: 0 });
    }
  }

  const ip = mediaIP || sessionIP;

  return { ip, port, codecs, telephoneEvent };
}

// ─── Generation ─────────────────────────────────────────────────────────────

/**
 * Generate an SDP body for a 200 OK answer.
 */
export function generateSDP(
  localIP: string,
  localPort: number,
  codecs: SDPCodec[],
  telephoneEvent?: number
): string {
  const sessionId = Math.floor(Math.random() * 1e9);
  const sessionVersion = Math.floor(Math.random() * 1e9);

  // Build payload type list
  const ptList = codecs.map((c) => c.payloadType);
  if (telephoneEvent !== undefined) ptList.push(telephoneEvent);

  const lines: string[] = [
    "v=0",
    `o=- ${sessionId} ${sessionVersion} IN IP4 ${localIP}`,
    "s=-",
    `c=IN IP4 ${localIP}`,
    "t=0 0",
    `m=audio ${localPort} RTP/AVP ${ptList.join(" ")}`,
  ];

  // Add rtpmap for each codec
  for (const codec of codecs) {
    lines.push(`a=rtpmap:${codec.payloadType} ${codec.name}/${codec.clockRate}`);
  }

  // Add telephone-event rtpmap + fmtp
  if (telephoneEvent !== undefined) {
    lines.push(`a=rtpmap:${telephoneEvent} telephone-event/8000`);
    lines.push(`a=fmtp:${telephoneEvent} 0-16`);
  }

  lines.push("a=sendrecv");

  return lines.join("\r\n") + "\r\n";
}

// ─── Codec Negotiation ──────────────────────────────────────────────────────

/**
 * Find the first codec from an SDP offer that matches our supported payload types.
 * Returns the matching codec, or null if no match.
 */
export function negotiateCodec(
  offer: SDPInfo,
  supportedPayloadTypes: number[]
): SDPCodec | null {
  const supported = new Set(supportedPayloadTypes);
  for (const codec of offer.codecs) {
    if (supported.has(codec.payloadType)) {
      return codec;
    }
  }
  return null;
}

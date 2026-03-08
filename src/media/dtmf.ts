// RFC 2833 DTMF Event Parsing
// Decodes DTMF telephone events from RTP payloads

// ─── Types ──────────────────────────────────────────────────────────────────

export interface DTMFEvent {
  /** Event code: 0-9, 10=*, 11=#, 12-15=A-D */
  event: number;
  /** True when this is the final packet for the event */
  endOfEvent: boolean;
  /** Volume in dBm0 (0-63) */
  volume: number;
  /** Duration in timestamp units */
  duration: number;
}

// ─── Parsing ────────────────────────────────────────────────────────────────

/**
 * Parse an RFC 2833 DTMF event from an RTP payload.
 *
 * Layout (4 bytes):
 *   byte 0:      event code
 *   byte 1:      E(1) R(1) volume(6)
 *   bytes 2-3:   duration (uint16 big-endian)
 */
export function parseDTMFEvent(payload: Buffer): DTMFEvent {
  if (payload.length < 4) {
    throw new Error(`DTMF payload too short: ${payload.length} bytes (need 4)`);
  }

  const event = payload[0];
  const endOfEvent = (payload[1] & 0x80) !== 0;
  const volume = payload[1] & 0x3f;
  const duration = payload.readUInt16BE(2);

  return { event, endOfEvent, volume, duration };
}

// ─── Event-to-Character Mapping ─────────────────────────────────────────────

const DTMF_CHARS = "0123456789*#ABCD";

/**
 * Convert a DTMF event code to its character representation.
 * 0-9 → '0'-'9', 10 → '*', 11 → '#', 12-15 → 'A'-'D'
 */
export function dtmfEventToChar(event: number): string {
  if (event < 0 || event > 15) {
    throw new Error(`Invalid DTMF event code: ${event}`);
  }
  return DTMF_CHARS[event];
}

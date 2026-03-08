import { describe, test, expect } from "bun:test";
import { parseDTMFEvent, dtmfEventToChar } from "../src/media/dtmf";
import {
  pcmToUlaw,
  ulawToPcm,
  pcmBufferToUlaw,
  ulawBufferToPcm,
} from "../src/media/audio";

// ─── DTMF Parsing Tests ────────────────────────────────────────────────────

describe("parseDTMFEvent", () => {
  test("parses digit 5 event", () => {
    // event=5, E=0, volume=10, duration=400
    const payload = Buffer.from([0x05, 0x0a, 0x01, 0x90]);
    const ev = parseDTMFEvent(payload);
    expect(ev.event).toBe(5);
    expect(ev.endOfEvent).toBe(false);
    expect(ev.volume).toBe(10);
    expect(ev.duration).toBe(400);
  });

  test("parses end-of-event flag", () => {
    // event=1, E=1, volume=10, duration=800
    const payload = Buffer.from([0x01, 0x8a, 0x03, 0x20]);
    const ev = parseDTMFEvent(payload);
    expect(ev.event).toBe(1);
    expect(ev.endOfEvent).toBe(true);
    expect(ev.volume).toBe(10);
    expect(ev.duration).toBe(800);
  });

  test("parses star (*) event", () => {
    // event=10 (*), E=0, volume=5, duration=160
    const payload = Buffer.from([0x0a, 0x05, 0x00, 0xa0]);
    const ev = parseDTMFEvent(payload);
    expect(ev.event).toBe(10);
    expect(ev.volume).toBe(5);
    expect(ev.duration).toBe(160);
  });

  test("parses hash (#) event", () => {
    // event=11 (#), E=1, volume=0, duration=320
    const payload = Buffer.from([0x0b, 0x80, 0x01, 0x40]);
    const ev = parseDTMFEvent(payload);
    expect(ev.event).toBe(11);
    expect(ev.endOfEvent).toBe(true);
    expect(ev.volume).toBe(0);
    expect(ev.duration).toBe(320);
  });

  test("throws on short payload", () => {
    expect(() => parseDTMFEvent(Buffer.from([0x05, 0x0a]))).toThrow(
      "DTMF payload too short"
    );
    expect(() => parseDTMFEvent(Buffer.from([]))).toThrow(
      "DTMF payload too short"
    );
  });
});

// ─── DTMF Character Mapping Tests ──────────────────────────────────────────

describe("dtmfEventToChar", () => {
  test("maps digits 0-9", () => {
    for (let i = 0; i <= 9; i++) {
      expect(dtmfEventToChar(i)).toBe(String(i));
    }
  });

  test("maps star and hash", () => {
    expect(dtmfEventToChar(10)).toBe("*");
    expect(dtmfEventToChar(11)).toBe("#");
  });

  test("maps A-D", () => {
    expect(dtmfEventToChar(12)).toBe("A");
    expect(dtmfEventToChar(13)).toBe("B");
    expect(dtmfEventToChar(14)).toBe("C");
    expect(dtmfEventToChar(15)).toBe("D");
  });

  test("throws on invalid event code", () => {
    expect(() => dtmfEventToChar(16)).toThrow("Invalid DTMF event code");
    expect(() => dtmfEventToChar(-1)).toThrow("Invalid DTMF event code");
  });
});

// ─── µ-law Encoding Tests ──────────────────────────────────────────────────

describe("pcmToUlaw", () => {
  test("silence (0) encodes to 0xFF", () => {
    expect(pcmToUlaw(0)).toBe(0xff);
  });

  test("max positive (32767) encodes to 0x80", () => {
    expect(pcmToUlaw(32767)).toBe(0x80);
  });

  test("max negative (-32768) encodes to 0x00", () => {
    expect(pcmToUlaw(-32768)).toBe(0x00);
  });

  test("small positive value encodes correctly", () => {
    const ulaw = pcmToUlaw(100);
    // Should be a valid µ-law value (0-255)
    expect(ulaw).toBeGreaterThanOrEqual(0);
    expect(ulaw).toBeLessThanOrEqual(255);
    // Positive values should have sign bit clear after complement
    // (complement means 0xFF ^ encoded, sign bit is bit 7 of pre-complement)
  });
});

describe("ulawToPcm", () => {
  test("0xFF (silence) decodes to 0", () => {
    expect(ulawToPcm(0xff)).toBe(0);
  });

  test("round-trip preserves sign for positive values", () => {
    const original = 1000;
    const encoded = pcmToUlaw(original);
    const decoded = ulawToPcm(encoded);
    expect(decoded).toBeGreaterThan(0);
  });

  test("round-trip preserves sign for negative values", () => {
    const original = -1000;
    const encoded = pcmToUlaw(original);
    const decoded = ulawToPcm(encoded);
    expect(decoded).toBeLessThan(0);
  });

  test("round-trip accuracy within quantization error", () => {
    // µ-law has ~14-bit dynamic range, so quantization error varies by level
    // For mid-range values, error should be small relative to the value
    const testValues = [0, 100, -100, 1000, -1000, 8000, -8000, 32000, -32000];
    for (const val of testValues) {
      const roundTrip = ulawToPcm(pcmToUlaw(val));
      const error = Math.abs(roundTrip - val);
      // Error should be within ~3% of the value or within 4 for small values
      const tolerance = Math.max(4, Math.abs(val) * 0.03);
      expect(error).toBeLessThanOrEqual(tolerance);
    }
  });
});

// ─── Bulk Conversion Tests ─────────────────────────────────────────────────

describe("bulk conversion", () => {
  test("pcmBufferToUlaw converts all samples", () => {
    const pcm = new Int16Array([0, 100, -100, 1000, -1000]);
    const ulaw = pcmBufferToUlaw(pcm);
    expect(ulaw.length).toBe(5);
    expect(ulaw[0]).toBe(pcmToUlaw(0));
    expect(ulaw[1]).toBe(pcmToUlaw(100));
    expect(ulaw[2]).toBe(pcmToUlaw(-100));
  });

  test("ulawBufferToPcm converts all samples", () => {
    const ulaw = new Uint8Array([0xff, 0x80, 0x00]);
    const pcm = ulawBufferToPcm(ulaw);
    expect(pcm.length).toBe(3);
    expect(pcm[0]).toBe(ulawToPcm(0xff)); // silence
  });

  test("round-trip bulk conversion", () => {
    const original = new Int16Array([0, 500, -500, 5000, -5000, 20000, -20000]);
    const ulaw = pcmBufferToUlaw(original);
    const decoded = ulawBufferToPcm(ulaw);
    expect(decoded.length).toBe(original.length);
    for (let i = 0; i < original.length; i++) {
      const error = Math.abs(decoded[i] - original[i]);
      const tolerance = Math.max(4, Math.abs(original[i]) * 0.03);
      expect(error).toBeLessThanOrEqual(tolerance);
    }
  });
});

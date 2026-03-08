import { describe, test, expect, afterEach } from "bun:test";
import {
  parseRTPPacket,
  serializeRTPPacket,
  allocatePort,
  releasePort,
  allocatedPortCount,
  resetPortPool,
} from "../src/media/rtp";

// ─── Reset port pool between tests ─────────────────────────────────────────

afterEach(() => {
  resetPortPool();
});

// ─── Test Data ──────────────────────────────────────────────────────────────

/** Build a standard 172-byte RTP packet (12-byte header + 160-byte payload) */
function makeTestPacket(): Buffer {
  const header = Buffer.alloc(12);
  // V=2, P=0, X=0, CC=0
  header[0] = 0x80;
  // M=1, PT=0 (PCMU)
  header[1] = 0x80;
  // Seq = 1234
  header.writeUInt16BE(1234, 2);
  // Timestamp = 160000
  header.writeUInt32BE(160000, 4);
  // SSRC = 0xDEADBEEF
  header.writeUInt32BE(0xdeadbeef, 8);

  // 160 bytes of payload (silence-ish)
  const payload = Buffer.alloc(160, 0xff);

  return Buffer.concat([header, payload]);
}

// ─── Parsing Tests ──────────────────────────────────────────────────────────

describe("parseRTPPacket", () => {
  test("parses 172-byte packet (12 header + 160 payload)", () => {
    const data = makeTestPacket();
    expect(data.length).toBe(172);

    const pkt = parseRTPPacket(data);
    expect(pkt.version).toBe(2);
    expect(pkt.padding).toBe(false);
    expect(pkt.extension).toBe(false);
    expect(pkt.marker).toBe(true);
    expect(pkt.payloadType).toBe(0);
    expect(pkt.sequenceNumber).toBe(1234);
    expect(pkt.timestamp).toBe(160000);
    expect(pkt.ssrc).toBe(0xdeadbeef);
    expect(pkt.payload.length).toBe(160);
  });

  test("parses marker bit correctly", () => {
    const data = makeTestPacket();
    // Clear marker bit
    data[1] = 0x00; // M=0, PT=0
    const pkt = parseRTPPacket(data);
    expect(pkt.marker).toBe(false);
    expect(pkt.payloadType).toBe(0);
  });

  test("parses various payload types", () => {
    const data = makeTestPacket();
    data[1] = 0x08; // M=0, PT=8 (PCMA)
    const pkt = parseRTPPacket(data);
    expect(pkt.payloadType).toBe(8);
    expect(pkt.marker).toBe(false);
  });

  test("skips CSRC list", () => {
    // Build packet with CC=2 (two CSRCs)
    const header = Buffer.alloc(12 + 8); // 12 + 2*4 CSRC bytes
    header[0] = 0x82; // V=2, CC=2
    header[1] = 0x00; // M=0, PT=0
    header.writeUInt16BE(42, 2);
    header.writeUInt32BE(500, 4);
    header.writeUInt32BE(0x12345678, 8);
    // CSRC entries
    header.writeUInt32BE(0xaaaa, 12);
    header.writeUInt32BE(0xbbbb, 16);

    const payload = Buffer.from([0x01, 0x02, 0x03]);
    const data = Buffer.concat([header, payload]);

    const pkt = parseRTPPacket(data);
    expect(pkt.sequenceNumber).toBe(42);
    expect(pkt.payload.length).toBe(3);
    expect(pkt.payload[0]).toBe(0x01);
  });

  test("throws on short packet", () => {
    expect(() => parseRTPPacket(Buffer.alloc(5))).toThrow("RTP packet too short");
    expect(() => parseRTPPacket(Buffer.alloc(11))).toThrow("RTP packet too short");
  });

  test("handles minimum valid packet (12 bytes, no payload)", () => {
    const header = Buffer.alloc(12);
    header[0] = 0x80; // V=2
    header[1] = 0x00; // PT=0
    const pkt = parseRTPPacket(header);
    expect(pkt.version).toBe(2);
    expect(pkt.payload.length).toBe(0);
  });
});

// ─── Serialization Tests ────────────────────────────────────────────────────

describe("serializeRTPPacket", () => {
  test("round-trip: parse → serialize → parse", () => {
    const original = makeTestPacket();
    const parsed = parseRTPPacket(original);
    const serialized = serializeRTPPacket(parsed);
    const reparsed = parseRTPPacket(serialized);

    expect(reparsed.version).toBe(parsed.version);
    expect(reparsed.marker).toBe(parsed.marker);
    expect(reparsed.payloadType).toBe(parsed.payloadType);
    expect(reparsed.sequenceNumber).toBe(parsed.sequenceNumber);
    expect(reparsed.timestamp).toBe(parsed.timestamp);
    expect(reparsed.ssrc).toBe(parsed.ssrc);
    expect(reparsed.payload.length).toBe(parsed.payload.length);
  });

  test("serializes marker bit and payload type correctly", () => {
    const packet = {
      version: 2,
      padding: false,
      extension: false,
      marker: true,
      payloadType: 101,
      sequenceNumber: 9999,
      timestamp: 320000,
      ssrc: 0x11223344,
      payload: Buffer.from([0xaa, 0xbb]),
    };

    const data = serializeRTPPacket(packet);
    expect(data.length).toBe(14); // 12 header + 2 payload
    expect(data[0]).toBe(0x80); // V=2
    expect(data[1]).toBe(0x80 | 101); // M=1, PT=101
    expect(data.readUInt16BE(2)).toBe(9999);
    expect(data.readUInt32BE(4)).toBe(320000);
    expect(data.readUInt32BE(8)).toBe(0x11223344);
    expect(data[12]).toBe(0xaa);
    expect(data[13]).toBe(0xbb);
  });

  test("handles sequence number wrap at 65535", () => {
    const packet = {
      version: 2,
      padding: false,
      extension: false,
      marker: false,
      payloadType: 0,
      sequenceNumber: 65535,
      timestamp: 0,
      ssrc: 0,
      payload: Buffer.alloc(0),
    };

    const data = serializeRTPPacket(packet);
    expect(data.readUInt16BE(2)).toBe(65535);

    // Wrap to 0
    packet.sequenceNumber = (65535 + 1) & 0xffff;
    const wrapped = serializeRTPPacket(packet);
    expect(wrapped.readUInt16BE(2)).toBe(0);
  });
});

// ─── Port Pool Tests ────────────────────────────────────────────────────────

describe("port pool", () => {
  test("allocates even ports starting from 10000", () => {
    const port1 = allocatePort();
    expect(port1).toBe(10000);
    expect(port1 % 2).toBe(0);

    const port2 = allocatePort();
    expect(port2).toBe(10002);
    expect(port2 % 2).toBe(0);
  });

  test("all allocated ports are even", () => {
    for (let i = 0; i < 10; i++) {
      const port = allocatePort();
      expect(port % 2).toBe(0);
    }
  });

  test("release makes port available again", () => {
    const port1 = allocatePort();
    expect(port1).toBe(10000);

    releasePort(port1);

    const port2 = allocatePort();
    expect(port2).toBe(10000); // Re-allocated
  });

  test("tracks allocation count", () => {
    expect(allocatedPortCount()).toBe(0);
    allocatePort();
    allocatePort();
    expect(allocatedPortCount()).toBe(2);
    releasePort(10000);
    expect(allocatedPortCount()).toBe(1);
  });

  test("resetPortPool clears all allocations", () => {
    allocatePort();
    allocatePort();
    allocatePort();
    expect(allocatedPortCount()).toBe(3);
    resetPortPool();
    expect(allocatedPortCount()).toBe(0);
  });
});

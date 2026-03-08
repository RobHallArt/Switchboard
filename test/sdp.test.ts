import { describe, test, expect } from "bun:test";
import { parseSDP, generateSDP, negotiateCodec } from "../src/media/sdp";

// ─── Test SDP Bodies ────────────────────────────────────────────────────────

const INVITE_SDP = [
  "v=0",
  "o=- 123456 654321 IN IP4 192.168.1.50",
  "s=-",
  "c=IN IP4 192.168.1.50",
  "t=0 0",
  "m=audio 8000 RTP/AVP 0 8 101",
  "a=rtpmap:0 PCMU/8000",
  "a=rtpmap:8 PCMA/8000",
  "a=rtpmap:101 telephone-event/8000",
  "a=sendrecv",
].join("\r\n");

const MINIMAL_SDP = [
  "v=0",
  "o=- 1 1 IN IP4 10.0.0.1",
  "s=-",
  "c=IN IP4 10.0.0.1",
  "t=0 0",
  "m=audio 4000 RTP/AVP 0",
].join("\r\n");

const MEDIA_LEVEL_C_SDP = [
  "v=0",
  "o=- 1 1 IN IP4 10.0.0.1",
  "s=-",
  "c=IN IP4 10.0.0.1",
  "t=0 0",
  "m=audio 5000 RTP/AVP 0 8",
  "c=IN IP4 192.168.1.99",
  "a=rtpmap:0 PCMU/8000",
  "a=rtpmap:8 PCMA/8000",
].join("\r\n");

const MULTI_MEDIA_SDP = [
  "v=0",
  "o=- 1 1 IN IP4 10.0.0.1",
  "s=-",
  "c=IN IP4 10.0.0.1",
  "t=0 0",
  "m=audio 6000 RTP/AVP 0 101",
  "a=rtpmap:0 PCMU/8000",
  "a=rtpmap:101 telephone-event/8000",
  "m=video 7000 RTP/AVP 96",
  "a=rtpmap:96 H264/90000",
].join("\r\n");

// ─── parseSDP Tests ─────────────────────────────────────────────────────────

describe("parseSDP", () => {
  test("parses real SDP from INVITE", () => {
    const info = parseSDP(INVITE_SDP);
    expect(info.ip).toBe("192.168.1.50");
    expect(info.port).toBe(8000);
    expect(info.codecs.length).toBe(2);
    expect(info.codecs[0].payloadType).toBe(0);
    expect(info.codecs[0].name).toBe("PCMU");
    expect(info.codecs[0].clockRate).toBe(8000);
    expect(info.codecs[1].payloadType).toBe(8);
    expect(info.codecs[1].name).toBe("PCMA");
    expect(info.codecs[1].clockRate).toBe(8000);
    expect(info.telephoneEvent).toBe(101);
  });

  test("uses static codec table for implicit codecs", () => {
    const info = parseSDP(MINIMAL_SDP);
    expect(info.ip).toBe("10.0.0.1");
    expect(info.port).toBe(4000);
    expect(info.codecs.length).toBe(1);
    expect(info.codecs[0].payloadType).toBe(0);
    expect(info.codecs[0].name).toBe("PCMU");
    expect(info.codecs[0].clockRate).toBe(8000);
    expect(info.telephoneEvent).toBeUndefined();
  });

  test("media-level c= overrides session-level", () => {
    const info = parseSDP(MEDIA_LEVEL_C_SDP);
    expect(info.ip).toBe("192.168.1.99");
    expect(info.port).toBe(5000);
    expect(info.codecs.length).toBe(2);
  });

  test("handles multi-media-section SDP (only parses audio)", () => {
    const info = parseSDP(MULTI_MEDIA_SDP);
    expect(info.port).toBe(6000);
    expect(info.codecs.length).toBe(1);
    expect(info.codecs[0].name).toBe("PCMU");
    expect(info.telephoneEvent).toBe(101);
  });

  test("parses SDP with bare newlines", () => {
    const bareNl = INVITE_SDP.replace(/\r\n/g, "\n");
    const info = parseSDP(bareNl);
    expect(info.ip).toBe("192.168.1.50");
    expect(info.port).toBe(8000);
    expect(info.codecs.length).toBe(2);
  });
});

// ─── generateSDP Tests ─────────────────────────────────────────────────────

describe("generateSDP", () => {
  test("generates valid SDP string", () => {
    const sdp = generateSDP("192.168.1.100", 10000, [
      { payloadType: 0, name: "PCMU", clockRate: 8000 },
    ]);
    expect(sdp).toContain("v=0");
    expect(sdp).toContain("c=IN IP4 192.168.1.100");
    expect(sdp).toContain("m=audio 10000 RTP/AVP 0");
    expect(sdp).toContain("a=rtpmap:0 PCMU/8000");
    expect(sdp).toContain("a=sendrecv");
  });

  test("includes telephone-event when specified", () => {
    const sdp = generateSDP(
      "192.168.1.100",
      10000,
      [{ payloadType: 0, name: "PCMU", clockRate: 8000 }],
      101
    );
    expect(sdp).toContain("m=audio 10000 RTP/AVP 0 101");
    expect(sdp).toContain("a=rtpmap:101 telephone-event/8000");
  });

  test("round-trip: generateSDP → parseSDP", () => {
    const codecs = [
      { payloadType: 0, name: "PCMU", clockRate: 8000 },
      { payloadType: 8, name: "PCMA", clockRate: 8000 },
    ];
    const sdp = generateSDP("10.0.0.5", 12000, codecs, 101);
    const parsed = parseSDP(sdp);

    expect(parsed.ip).toBe("10.0.0.5");
    expect(parsed.port).toBe(12000);
    expect(parsed.codecs.length).toBe(2);
    expect(parsed.codecs[0].name).toBe("PCMU");
    expect(parsed.codecs[1].name).toBe("PCMA");
    expect(parsed.telephoneEvent).toBe(101);
  });
});

// ─── negotiateCodec Tests ───────────────────────────────────────────────────

describe("negotiateCodec", () => {
  test("returns first matching codec", () => {
    const offer = parseSDP(INVITE_SDP);
    const result = negotiateCodec(offer, [8, 0]); // prefer PCMA
    expect(result).not.toBeNull();
    expect(result!.payloadType).toBe(0); // But PCMU comes first in offer
    expect(result!.name).toBe("PCMU");
  });

  test("returns PCMA when it matches first supported", () => {
    const offer = parseSDP(INVITE_SDP);
    // Offer has [0(PCMU), 8(PCMA)], supported only has 8
    const result = negotiateCodec(offer, [8]);
    expect(result).not.toBeNull();
    expect(result!.payloadType).toBe(8);
    expect(result!.name).toBe("PCMA");
  });

  test("returns null when no codec matches", () => {
    const offer = parseSDP(INVITE_SDP);
    const result = negotiateCodec(offer, [96, 97]); // no match
    expect(result).toBeNull();
  });
});

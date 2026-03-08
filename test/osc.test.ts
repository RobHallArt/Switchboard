import { describe, test, expect } from "bun:test";
import { encodeOSCMessage } from "../src/osc/client";

describe("OSC message encoding", () => {
  test("encodes address with null terminator and 4-byte padding", () => {
    const buf = encodeOSCMessage({ address: "/a", args: [] });
    // "/a" = 2 bytes + 1 null = 3, padded to 4
    // type tag "," = 1 byte + 1 null = 2, padded to 4
    expect(buf.length).toBe(8);
    // Address
    expect(buf.toString("utf-8", 0, 2)).toBe("/a");
    expect(buf[2]).toBe(0); // null terminator
    expect(buf[3]).toBe(0); // padding
    // Type tag
    expect(buf.toString("utf-8", 4, 5)).toBe(",");
    expect(buf[5]).toBe(0);
  });

  test("encodes address that's already 4-byte aligned (still gets null + padding)", () => {
    // "/abc" = 4 bytes + 1 null = 5, padded to 8
    const buf = encodeOSCMessage({ address: "/abc", args: [] });
    expect(buf.toString("utf-8", 0, 4)).toBe("/abc");
    expect(buf[4]).toBe(0); // null terminator
    expect(buf.subarray(0, 8).length).toBe(8); // padded to 8
  });

  test("encodes integer argument", () => {
    const buf = encodeOSCMessage({ address: "/x", args: [42] });
    // Address: "/x" → 4 bytes
    // Type tag: ",i" → 4 bytes
    // Int32: 42 → 4 bytes
    expect(buf.length).toBe(12);
    // Type tag should be ",i"
    expect(buf.toString("utf-8", 4, 6)).toBe(",i");
    // Integer value (big-endian)
    expect(buf.readInt32BE(8)).toBe(42);
  });

  test("encodes negative integer", () => {
    const buf = encodeOSCMessage({ address: "/x", args: [-1] });
    expect(buf.readInt32BE(8)).toBe(-1);
  });

  test("encodes float argument", () => {
    const buf = encodeOSCMessage({ address: "/x", args: [3.14] });
    // Type tag: ",f"
    expect(buf.toString("utf-8", 4, 6)).toBe(",f");
    // Float value
    const val = buf.readFloatBE(8);
    expect(Math.abs(val - 3.14)).toBeLessThan(0.001);
  });

  test("encodes string argument", () => {
    const buf = encodeOSCMessage({ address: "/x", args: ["hi"] });
    // Type tag: ",s"
    expect(buf.toString("utf-8", 4, 6)).toBe(",s");
    // String: "hi" + null = 3, padded to 4
    expect(buf.toString("utf-8", 8, 10)).toBe("hi");
    expect(buf[10]).toBe(0);
  });

  test("encodes blob argument", () => {
    const data = Buffer.from([0xde, 0xad, 0xbe, 0xef]);
    const buf = encodeOSCMessage({ address: "/x", args: [data] });
    // Type tag: ",b"
    expect(buf.toString("utf-8", 4, 6)).toBe(",b");
    // Blob: 4-byte length prefix + data
    expect(buf.readInt32BE(8)).toBe(4); // length
    expect(buf[12]).toBe(0xde);
    expect(buf[13]).toBe(0xad);
    expect(buf[14]).toBe(0xbe);
    expect(buf[15]).toBe(0xef);
  });

  test("encodes boolean true (no data bytes)", () => {
    const buf = encodeOSCMessage({ address: "/x", args: [true] });
    // Type tag: ",T"
    expect(buf.toString("utf-8", 4, 6)).toBe(",T");
    // No argument data — just address (4) + type tag (4)
    expect(buf.length).toBe(8);
  });

  test("encodes boolean false (no data bytes)", () => {
    const buf = encodeOSCMessage({ address: "/x", args: [false] });
    expect(buf.toString("utf-8", 4, 6)).toBe(",F");
    expect(buf.length).toBe(8);
  });

  test("encodes multiple arguments", () => {
    const buf = encodeOSCMessage({ address: "/test", args: [1, 2.5, "go"] });
    // Address: "/test" = 5 + null = 6, padded to 8
    // Type tag: ",ifs" = 4 + null = 5, padded to 8
    // Int32: 4, Float32: 4, String "go" + null = 3, padded to 4
    expect(buf.length).toBe(8 + 8 + 4 + 4 + 4);
    // Type tag
    expect(buf.toString("utf-8", 8, 12)).toBe(",ifs");
    // Int
    expect(buf.readInt32BE(16)).toBe(1);
    // Float
    expect(Math.abs(buf.readFloatBE(20) - 2.5)).toBeLessThan(0.001);
    // String
    expect(buf.toString("utf-8", 24, 26)).toBe("go");
  });

  test("encodes empty args", () => {
    const buf = encodeOSCMessage({ address: "/ping", args: [] });
    // "/ping" = 5 + null = 6, padded to 8
    // "," = 1 + null = 2, padded to 4
    expect(buf.length).toBe(12);
  });

  test("encodes typical OSC message for art installation", () => {
    const buf = encodeOSCMessage({
      address: "/trigger/1",
      args: [1, 0.75, "scene_a"],
    });
    // Should encode without throwing
    expect(buf.length).toBeGreaterThan(0);
    // Verify address is at the start
    expect(buf.toString("utf-8", 0, 10)).toBe("/trigger/1");
  });
});

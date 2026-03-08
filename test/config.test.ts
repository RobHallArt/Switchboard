import { describe, test, expect } from "bun:test";
import {
  parseFlowConfig,
  hasFlowExtension,
  getFlowExtension,
} from "../src/call/config";

describe("parseFlowConfig", () => {
  test("parses valid extension array and maps by number", () => {
    const config = parseFlowConfig([
      { number: "100", name: "Main Menu", flow: [{ type: "hangup" }] },
      { number: "200", name: "Info Line", flow: [] },
    ]);

    expect(config.extensions.size).toBe(2);
    expect(config.extensions.get("100")?.name).toBe("Main Menu");
    expect(config.extensions.get("200")?.name).toBe("Info Line");
  });

  test("handles empty flow array", () => {
    const config = parseFlowConfig([
      { number: "100", name: "Empty", flow: [] },
    ]);
    expect(config.extensions.get("100")?.flow).toEqual([]);
  });

  test("preserves nested menu structure", () => {
    const config = parseFlowConfig([
      {
        number: "100",
        name: "Menu",
        flow: [
          {
            type: "menu",
            options: {
              "1": {
                label: "Info",
                action: {
                  type: "sequence",
                  steps: [{ type: "playAudio", src: "./info.wav" }],
                },
              },
              "2": { label: "Nothing", action: null },
            },
          },
        ],
      },
    ]);

    const flow = config.extensions.get("100")!.flow;
    expect(flow[0].type).toBe("menu");
    const menu = flow[0] as any;
    expect(menu.options["1"].label).toBe("Info");
    expect(menu.options["1"].action.steps[0].type).toBe("playAudio");
    expect(menu.options["2"].action).toBeNull();
  });

  test("preserves apiCall with thenAction", () => {
    const config = parseFlowConfig([
      {
        number: "100",
        name: "API",
        flow: [
          {
            type: "apiCall",
            url: "http://example.com/api",
            method: "GET",
            thenAction: {
              type: "sequence",
              steps: [{ type: "hangup" }],
            },
          },
        ],
      },
    ]);

    const flow = config.extensions.get("100")!.flow;
    const apiCall = flow[0] as any;
    expect(apiCall.thenAction.steps[0].type).toBe("hangup");
  });

  test("throws on non-array input", () => {
    expect(() => parseFlowConfig({})).toThrow("must be an array");
    expect(() => parseFlowConfig("hi")).toThrow("must be an array");
    expect(() => parseFlowConfig(null)).toThrow("must be an array");
  });

  test("throws on missing number field", () => {
    expect(() => parseFlowConfig([{ name: "X", flow: [] }])).toThrow("'number'");
  });

  test("throws on missing name field", () => {
    expect(() => parseFlowConfig([{ number: "100", flow: [] }])).toThrow("'name'");
  });

  test("throws on missing flow field", () => {
    expect(() => parseFlowConfig([{ number: "100", name: "X" }])).toThrow("'flow'");
  });

  test("tolerates unknown action types (forward-compat)", () => {
    const config = parseFlowConfig([
      {
        number: "100",
        name: "Future",
        flow: [
          { type: "oscSend", address: "/trigger", args: [1] },
          { type: "hangup" },
        ],
      },
    ]);

    const flow = config.extensions.get("100")!.flow;
    expect(flow.length).toBe(2);
    expect(flow[0].type).toBe("oscSend");
  });

  test("parses empty array", () => {
    const config = parseFlowConfig([]);
    expect(config.extensions.size).toBe(0);
  });

  test("parses onHangup array when present", () => {
    const config = parseFlowConfig([
      {
        number: "100",
        name: "With Hangup",
        flow: [{ type: "hangup" }],
        onHangup: [{ type: "oscSend", host: "127.0.0.1", port: 9000, address: "/end", args: [] }],
      },
    ]);

    const ext = config.extensions.get("100")!;
    expect(ext.onHangup).toBeDefined();
    expect(ext.onHangup!.length).toBe(1);
    expect(ext.onHangup![0].type).toBe("oscSend");
  });

  test("onHangup is undefined when not in config", () => {
    const config = parseFlowConfig([
      { number: "100", name: "No Hangup", flow: [] },
    ]);
    expect(config.extensions.get("100")!.onHangup).toBeUndefined();
  });

  test("onHangup is undefined when not an array", () => {
    const config = parseFlowConfig([
      { number: "100", name: "Bad Hangup", flow: [], onHangup: "invalid" },
    ]);
    expect(config.extensions.get("100")!.onHangup).toBeUndefined();
  });
});

describe("hasFlowExtension / getFlowExtension", () => {
  const config = parseFlowConfig([
    { number: "100", name: "Main", flow: [{ type: "hangup" }] },
  ]);

  test("hasFlowExtension returns true for existing extension", () => {
    expect(hasFlowExtension(config, "100")).toBe(true);
  });

  test("hasFlowExtension returns false for non-existing extension", () => {
    expect(hasFlowExtension(config, "999")).toBe(false);
  });

  test("getFlowExtension returns extension for existing number", () => {
    const ext = getFlowExtension(config, "100");
    expect(ext).toBeDefined();
    expect(ext!.name).toBe("Main");
    expect(ext!.flow[0].type).toBe("hangup");
  });

  test("getFlowExtension returns undefined for non-existing number", () => {
    expect(getFlowExtension(config, "999")).toBeUndefined();
  });
});

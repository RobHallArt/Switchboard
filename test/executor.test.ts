import { describe, test, expect, mock } from "bun:test";
import { executeFlow, executeDetachedFlow, interpolate } from "../src/call/executor";
import type { CallSession } from "../src/call/session";
import type { ActionConfig, FlowConfig } from "../src/call/config";

// ─── Mock CallSession ───────────────────────────────────────────────────────

function createMockSession(overrides: Partial<CallSession> = {}): CallSession & { calls: string[]; dtmfDigits: string[] } {
  const calls: string[] = [];
  const dtmfDigits: string[] = [];
  let dtmfIndex = 0;

  return {
    id: "test-call-id",
    callerId: "200",
    calledNumber: "100",
    state: "active",
    context: {},
    calls,
    dtmfDigits,

    async answer() { calls.push("answer"); },

    async playAudio(pcmData: Int16Array) {
      calls.push(`playAudio:${pcmData.length}`);
    },

    waitForDTMF(timeoutMs?: number): Promise<string | null> {
      calls.push(`waitForDTMF:${timeoutMs ?? 10000}`);
      if (dtmfIndex < dtmfDigits.length) {
        return Promise.resolve(dtmfDigits[dtmfIndex++]);
      }
      return Promise.resolve(null);
    },

    async hangup() {
      calls.push("hangup");
      (this as any).state = "ended";
    },

    cleanup() { calls.push("cleanup"); },

    onHangup() {},
    getMediaInfo() { return null; },

    ...overrides,
  };
}

// ─── Mock FlowConfig ────────────────────────────────────────────────────────

function createMockConfig(extensions: Record<string, ActionConfig[]> = {}): FlowConfig {
  const map = new Map<string, { number: string; name: string; flow: ActionConfig[] }>();
  for (const [num, flow] of Object.entries(extensions)) {
    map.set(num, { number: num, name: `Ext ${num}`, flow });
  }
  return { extensions: map };
}

// ─── Tests ──────────────────────────────────────────────────────────────────

describe("executeFlow", () => {
  // We need to mock getAudioData since we can't actually run ffmpeg in tests
  // The executor calls getAudioData for playAudio actions, so we mock it at module level

  test("empty flow completes without error", async () => {
    const session = createMockSession();
    const config = createMockConfig();
    await executeFlow([], { session, config });
    expect(session.calls.length).toBe(0);
  });

  test("stops when session state is ended", async () => {
    const session = createMockSession();
    session.state = "ended";
    const config = createMockConfig();
    await executeFlow(
      [{ type: "hangup" }, { type: "hangup" }],
      { session, config }
    );
    expect(session.calls).not.toContain("hangup");
  });

  test("hangup action calls session.hangup", async () => {
    const session = createMockSession();
    const config = createMockConfig();
    await executeFlow([{ type: "hangup" }], { session, config });
    expect(session.calls).toContain("hangup");
  });

  test("skipped action types log warning and continue", async () => {
    const session = createMockSession();
    const config = createMockConfig();
    await executeFlow(
      [
        { type: "realtimeAI", provider: "openai" } as any,
        { type: "hangup" },
      ],
      { session, config }
    );
    expect(session.calls).toContain("hangup");
  });

  test("continues after action error", async () => {
    const session = createMockSession({
      async playAudio() { throw new Error("test error"); },
    });
    (session as any).calls = session.calls; // preserve calls array
    const config = createMockConfig();

    // playAudio will throw but execution should continue to hangup
    await executeFlow(
      [
        { type: "playAudio", src: "./nonexistent.wav" } as ActionConfig,
        { type: "hangup" },
      ],
      { session, config }
    );
    expect(session.calls).toContain("hangup");
  });
});

describe("menu action", () => {
  test("selects branch on valid digit", async () => {
    const session = createMockSession();
    session.dtmfDigits.push("1");
    const config = createMockConfig();

    const menuAction: ActionConfig = {
      type: "menu",
      options: {
        "1": {
          label: "Option 1",
          action: { type: "sequence", steps: [{ type: "hangup" }] },
        },
        "2": {
          label: "Option 2",
          action: { type: "sequence", steps: [] },
        },
      },
    };

    await executeFlow([menuAction], { session, config });
    expect(session.calls).toContain("hangup");
  });

  test("retries on timeout up to 3 times", async () => {
    const session = createMockSession();
    // No digits queued — all timeouts
    const config = createMockConfig();

    const menuAction: ActionConfig = {
      type: "menu",
      options: {
        "1": { label: "A", action: { type: "sequence", steps: [] } },
      },
    };

    await executeFlow([menuAction], { session, config });
    // Should have called waitForDTMF 3 times (3 timeout attempts)
    const dtmfCalls = session.calls.filter((c) => c.startsWith("waitForDTMF"));
    expect(dtmfCalls.length).toBe(3);
  });

  test("invalid digits don't count against attempts", async () => {
    const session = createMockSession();
    // Push invalid digits followed by timeouts
    session.dtmfDigits.push("9", "8", "7"); // 3 invalid
    // After 3 invalid, will get 3 null timeouts
    const config = createMockConfig();

    const menuAction: ActionConfig = {
      type: "menu",
      options: {
        "1": { label: "A", action: { type: "sequence", steps: [] } },
      },
    };

    await executeFlow([menuAction], { session, config });
    // 3 invalid digits (no attempt count) + 3 timeouts (attempt count) = 6 total calls
    const dtmfCalls = session.calls.filter((c) => c.startsWith("waitForDTMF"));
    expect(dtmfCalls.length).toBe(6);
  });
});

describe("apiCall action", () => {
  test("stores response in context and runs thenAction", async () => {
    // Mock global fetch
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => ({
      status: 200,
      json: async () => ({ result: "ok" }),
      text: async () => '{"result":"ok"}',
    })) as any;

    try {
      const session = createMockSession();
      const config = createMockConfig();

      const apiAction: ActionConfig = {
        type: "apiCall",
        url: "http://example.com/api",
        method: "GET",
        thenAction: {
          type: "sequence",
          steps: [{ type: "hangup" }],
        },
      };

      await executeFlow([apiAction], { session, config });
      expect(session.context.response).toEqual({ result: "ok" });
      expect(session.context.statusCode).toBe(200);
      expect(session.calls).toContain("hangup");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

describe("transfer action", () => {
  test("executes target extension's flow", async () => {
    const session = createMockSession();
    const config = createMockConfig({
      "201": [{ type: "hangup" }],
    });

    const transferAction: ActionConfig = {
      type: "transfer",
      extension: "201",
    };

    await executeFlow([transferAction], { session, config });
    expect(session.calls).toContain("hangup");
  });

  test("logs and continues if target extension not found", async () => {
    const session = createMockSession();
    const config = createMockConfig();

    await executeFlow(
      [
        { type: "transfer", extension: "999" } as ActionConfig,
        { type: "hangup" },
      ],
      { session, config }
    );
    expect(session.calls).toContain("hangup");
  });

  test("falls back to bridgeToPhone when extension not in flow config", async () => {
    const session = createMockSession();
    const config = createMockConfig();
    let bridgedTo = "";

    await executeFlow(
      [{ type: "transfer", extension: "201" } as ActionConfig],
      {
        session,
        config,
        bridgeToPhone: async (user) => {
          bridgedTo = user;
          return true;
        },
      }
    );
    expect(bridgedTo).toBe("201");
  });

  test("skips transfer when bridgeToPhone returns false (offline)", async () => {
    const session = createMockSession();
    const config = createMockConfig();

    await executeFlow(
      [
        { type: "transfer", extension: "201" } as ActionConfig,
        { type: "hangup" },
      ],
      {
        session,
        config,
        bridgeToPhone: async () => false,
      }
    );
    // Should continue to hangup after skipped transfer
    expect(session.calls).toContain("hangup");
  });

  test("prefers flow extension over bridgeToPhone", async () => {
    const session = createMockSession();
    const config = createMockConfig({ "201": [{ type: "hangup" }] });
    let bridgeCalled = false;

    await executeFlow(
      [{ type: "transfer", extension: "201" } as ActionConfig],
      {
        session,
        config,
        bridgeToPhone: async () => { bridgeCalled = true; return true; },
      }
    );
    expect(bridgeCalled).toBe(false);
    expect(session.calls).toContain("hangup");
  });
});

describe("interpolate", () => {
  test("replaces simple {key} placeholders", () => {
    expect(interpolate("Hello {name}", { name: "World" })).toBe("Hello World");
  });

  test("replaces nested {a.b} placeholders", () => {
    expect(interpolate("{user.id}", { user: { id: 42 } })).toBe("42");
  });

  test("missing keys resolve to empty string", () => {
    expect(interpolate("Hi {missing}", {})).toBe("Hi ");
  });

  test("deeply nested path", () => {
    expect(interpolate("{a.b.c}", { a: { b: { c: "deep" } } })).toBe("deep");
  });

  test("multiple replacements", () => {
    expect(interpolate("{a}/{b}", { a: "foo", b: "bar" })).toBe("foo/bar");
  });

  test("no placeholders returns original", () => {
    expect(interpolate("no placeholders", {})).toBe("no placeholders");
  });

  test("null intermediate resolves to empty", () => {
    expect(interpolate("{a.b}", { a: null })).toBe("");
  });
});

describe("executeDetachedFlow", () => {
  test("empty flow completes without error", async () => {
    await executeDetachedFlow([], {});
  });

  test("skips unsupported actions like playAudio", async () => {
    // Should not throw — just logs and skips
    await executeDetachedFlow(
      [{ type: "playAudio", src: "./test.wav" } as any],
      {}
    );
  });

  test("handles apiCall action", async () => {
    const originalFetch = globalThis.fetch;
    let fetchedUrl = "";
    globalThis.fetch = (async (url: string, opts: any) => {
      fetchedUrl = url;
      return { status: 200, json: async () => ({}) };
    }) as any;

    try {
      await executeDetachedFlow(
        [{ type: "apiCall", url: "http://example.com/hangup", method: "POST", thenAction: null } as any],
        {}
      );
      expect(fetchedUrl).toBe("http://example.com/hangup");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("interpolates template variables in apiCall URL", async () => {
    const originalFetch = globalThis.fetch;
    let fetchedUrl = "";
    globalThis.fetch = (async (url: string) => {
      fetchedUrl = url;
      return { status: 200, json: async () => ({}) };
    }) as any;

    try {
      await executeDetachedFlow(
        [{ type: "apiCall", url: "http://example.com/{callId}", method: "GET", thenAction: null } as any],
        { callId: "abc123" }
      );
      expect(fetchedUrl).toBe("http://example.com/abc123");
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  test("continues after error in one action", async () => {
    const originalFetch = globalThis.fetch;
    let called = false;
    // First call will fail (oscSend with bad params), second should still run
    globalThis.fetch = (async () => {
      called = true;
      return { status: 200, json: async () => ({}) };
    }) as any;

    try {
      await executeDetachedFlow(
        [
          { type: "oscSend", host: "0.0.0.0", port: 0, address: "/bad", args: [] } as any,
          { type: "apiCall", url: "http://example.com/ok", method: "GET", thenAction: null } as any,
        ],
        {}
      );
      expect(called).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });
});

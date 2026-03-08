import { describe, test, expect, mock, beforeEach, afterEach } from "bun:test";
import { textToSpeech, getAvailableVoices, clearTTSCache } from "../src/media/tts";
import { existsSync, mkdirSync, rmSync } from "fs";

// ─── Helpers ────────────────────────────────────────────────────────────────

describe("TTS Module", () => {
  beforeEach(() => {
    clearTTSCache();
  });

  describe("getAvailableVoices", () => {
    test("returns voices with a provider name", () => {
      const result = getAvailableVoices();
      expect(result.provider).toBeTruthy();
      expect(Array.isArray(result.voices)).toBe(true);
      expect(result.voices.length).toBeGreaterThan(0);
    });

    test("returns OpenAI voices when OPENAI_API_KEY is set", () => {
      const original = process.env.OPENAI_API_KEY;
      process.env.OPENAI_API_KEY = "test-key";
      try {
        const result = getAvailableVoices();
        expect(result.provider).toBe("openai");
        expect(result.voices).toContain("alloy");
        expect(result.voices).toContain("nova");
        expect(result.voices).toContain("shimmer");
      } finally {
        if (original) process.env.OPENAI_API_KEY = original;
        else delete process.env.OPENAI_API_KEY;
      }
    });

    test("returns system voices when no OPENAI_API_KEY", () => {
      const original = process.env.OPENAI_API_KEY;
      delete process.env.OPENAI_API_KEY;
      try {
        const result = getAvailableVoices();
        expect(result.provider).not.toBe("openai");
        expect(result.voices.length).toBeGreaterThan(0);
      } finally {
        if (original) process.env.OPENAI_API_KEY = original;
      }
    });
  });

  describe("textToSpeech (system provider)", () => {
    // Only run system TTS tests on macOS where "say" is available
    const isMac = process.platform === "darwin";

    (isMac ? test : test.skip)("generates PCM audio from text", async () => {
      const pcm = await textToSpeech("Hello", { provider: "system" });
      expect(pcm).toBeInstanceOf(Int16Array);
      expect(pcm.length).toBeGreaterThan(0);
    });

    (isMac ? test : test.skip)("caches identical text in memory", async () => {
      const pcm1 = await textToSpeech("Cache test", { provider: "system" });
      const pcm2 = await textToSpeech("Cache test", { provider: "system" });
      // Same reference from cache
      expect(pcm1).toBe(pcm2);
    });

    (isMac ? test : test.skip)("different text produces different audio", async () => {
      const pcm1 = await textToSpeech("Hello world", { provider: "system" });
      const pcm2 = await textToSpeech("Goodbye world", { provider: "system" });
      expect(pcm1).not.toBe(pcm2);
    });

    (isMac ? test : test.skip)("different voices produce different cache entries", async () => {
      const pcm1 = await textToSpeech("Voice test", { provider: "system", voice: "Samantha" });
      const pcm2 = await textToSpeech("Voice test", { provider: "system", voice: "Daniel" });
      // Different cache keys, so different references
      expect(pcm1).not.toBe(pcm2);
    });
  });

  describe("clearTTSCache", () => {
    test("clears in-memory cache", () => {
      // Just verify it doesn't throw
      clearTTSCache();
    });
  });
});

// Text-to-Speech Integration
// Converts text to 8kHz mono PCM via configurable providers
// Supports OpenAI TTS API (high quality) and local system TTS (fallback)

import { loadAudioFile } from "./audio";
import { createHash } from "crypto";
import { existsSync, mkdirSync, unlinkSync } from "fs";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface TTSOptions {
  voice?: string;
  provider?: "openai" | "system";
}

// ─── Cache ──────────────────────────────────────────────────────────────────

const pcmCache = new Map<string, Int16Array>();
const CACHE_DIR = ".cache/tts";

function cacheKey(text: string, opts: TTSOptions): string {
  const provider = opts.provider || getDefaultProvider();
  const voice = opts.voice || getDefaultVoice(provider);
  return createHash("sha256")
    .update(`${provider}:${voice}:${text}`)
    .digest("hex");
}

function ensureCacheDir(): void {
  if (!existsSync(CACHE_DIR)) {
    mkdirSync(CACHE_DIR, { recursive: true });
  }
}

// ─── Provider Detection ─────────────────────────────────────────────────────

function getDefaultProvider(): "openai" | "system" {
  return process.env.OPENAI_API_KEY ? "openai" : "system";
}

function getDefaultVoice(provider: string): string {
  if (provider === "openai") return "alloy";
  // macOS "say" voices; Linux would use espeak-ng default
  return process.platform === "darwin" ? "Samantha" : "default";
}

// ─── Main Entry Point ───────────────────────────────────────────────────────

/**
 * Convert text to 8kHz mono 16-bit PCM audio.
 * Uses in-memory cache and disk cache to avoid re-generating identical text.
 */
export async function textToSpeech(
  text: string,
  opts: TTSOptions = {}
): Promise<Int16Array> {
  const provider = opts.provider || getDefaultProvider();
  const voice = opts.voice || getDefaultVoice(provider);
  const key = cacheKey(text, { provider, voice });

  // 1. Check in-memory cache
  const cached = pcmCache.get(key);
  if (cached) return cached;

  // 2. Check disk cache
  ensureCacheDir();
  const diskPath = `${CACHE_DIR}/${key}.raw`;
  if (existsSync(diskPath)) {
    const buf = await Bun.file(diskPath).arrayBuffer();
    const pcm = new Int16Array(buf);
    pcmCache.set(key, pcm);
    return pcm;
  }

  // 3. Generate audio
  console.log(`[tts] Generating: "${text.substring(0, 60)}${text.length > 60 ? "..." : ""}" (${provider}/${voice})`);

  let pcm: Int16Array;
  if (provider === "openai") {
    pcm = await openaiTTS(text, voice);
  } else {
    pcm = await systemTTS(text, voice);
  }

  // 4. Cache to memory and disk
  pcmCache.set(key, pcm);
  await Bun.write(diskPath, new Uint8Array(pcm.buffer, pcm.byteOffset, pcm.byteLength));

  return pcm;
}

// ─── OpenAI TTS Provider ────────────────────────────────────────────────────

async function openaiTTS(text: string, voice: string): Promise<Int16Array> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY not set");
  }

  const model = process.env.TTS_MODEL || "tts-1";

  const res = await fetch("https://api.openai.com/v1/audio/speech", {
    method: "POST",
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "Content-Type": "application/json",
    },
    body: JSON.stringify({
      model,
      input: text,
      voice,
      response_format: "wav",
    }),
  });

  if (!res.ok) {
    const body = await res.text();
    throw new Error(`OpenAI TTS failed (${res.status}): ${body}`);
  }

  // Write WAV to temp file, then decode via ffmpeg to 8kHz mono PCM
  const wavData = await res.arrayBuffer();
  const tmpPath = `${CACHE_DIR}/_openai_tmp_${Date.now()}.wav`;
  await Bun.write(tmpPath, wavData);

  try {
    const pcm = await loadAudioFile(tmpPath);
    return pcm;
  } finally {
    try { unlinkSync(tmpPath); } catch {}
  }
}

// ─── System TTS Provider ────────────────────────────────────────────────────

async function systemTTS(text: string, voice: string): Promise<Int16Array> {
  const tmpPath = `${CACHE_DIR}/_sys_tmp_${Date.now()}.aiff`;

  if (process.platform === "darwin") {
    // macOS "say" command → AIFF file → ffmpeg → PCM
    const sayProc = Bun.spawn(
      ["say", "-v", voice, "-o", tmpPath, text],
      { stdout: "pipe", stderr: "pipe" }
    );
    const sayExit = await sayProc.exited;
    if (sayExit !== 0) {
      const stderr = await new Response(sayProc.stderr).text();
      throw new Error(`say failed (exit ${sayExit}): ${stderr}`);
    }

    try {
      const pcm = await loadAudioFile(tmpPath);
      return pcm;
    } finally {
      try { unlinkSync(tmpPath); } catch {}
    }
  } else {
    // Linux: espeak-ng → WAV → ffmpeg → PCM
    const wavPath = `${CACHE_DIR}/_espeak_tmp_${Date.now()}.wav`;
    const args = ["espeak-ng", "-v", voice, "-w", wavPath, text];
    const proc = Bun.spawn(args, { stdout: "pipe", stderr: "pipe" });
    const exitCode = await proc.exited;
    if (exitCode !== 0) {
      const stderr = await new Response(proc.stderr).text();
      throw new Error(`espeak-ng failed (exit ${exitCode}): ${stderr}`);
    }

    try {
      const pcm = await loadAudioFile(wavPath);
      return pcm;
    } finally {
      try {
        const { unlink } = await import("fs/promises");
        await unlink(wavPath);
      } catch {}
    }
  }
}

// ─── Available Voices ───────────────────────────────────────────────────────

/**
 * Return available voices for the current provider.
 */
export function getAvailableVoices(): { provider: string; voices: string[] } {
  const provider = getDefaultProvider();
  if (provider === "openai") {
    return {
      provider: "openai",
      voices: ["alloy", "ash", "coral", "echo", "fable", "onyx", "nova", "sage", "shimmer"],
    };
  }
  if (process.platform === "darwin") {
    return {
      provider: "system (macOS say)",
      voices: ["Samantha", "Alex", "Daniel", "Karen", "Moira", "Tessa", "Veena"],
    };
  }
  return {
    provider: "system (espeak-ng)",
    voices: ["default", "en", "en-us", "en-gb"],
  };
}

/**
 * Clear all cached TTS audio (memory + disk).
 */
export function clearTTSCache(): void {
  pcmCache.clear();
  console.log("[tts] In-memory cache cleared");
}

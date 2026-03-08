// Flow Configuration Loader & Audio Cache
// Loads the JSON export from the visual flow editor

import { loadAudioFile } from "../media/audio";

// ─── Types ──────────────────────────────────────────────────────────────────

export type ActionConfig =
  | { type: "playAudio"; src: string }
  | { type: "playTTS"; text: string }
  | { type: "menu"; options: Record<string, {
      label: string;
      action: { type: "sequence"; steps: ActionConfig[] } | null;
    }> }
  | { type: "apiCall"; url: string; method: string;
      thenAction: { type: "sequence"; steps: ActionConfig[] } | null }
  | { type: "transfer"; extension: string }
  | { type: "hangup" }
  | { type: string; [key: string]: any }; // forward-compat for deferred types

export interface ExtensionConfig {
  number: string;
  name: string;
  flow: ActionConfig[];
  onHangup?: ActionConfig[];
}

export interface FlowConfig {
  extensions: Map<string, ExtensionConfig>;
}

// ─── Config Parsing ─────────────────────────────────────────────────────────

/**
 * Parse raw JSON into a FlowConfig. Expects an array of extension objects.
 */
export function parseFlowConfig(json: unknown): FlowConfig {
  if (!Array.isArray(json)) {
    throw new Error("Flow config must be an array of extensions");
  }

  const extensions = new Map<string, ExtensionConfig>();

  for (const ext of json) {
    if (!ext || typeof ext !== "object") {
      throw new Error("Each extension must be an object");
    }
    if (typeof ext.number !== "string" || !ext.number) {
      throw new Error("Each extension must have a 'number' string");
    }
    if (typeof ext.name !== "string") {
      throw new Error("Each extension must have a 'name' string");
    }
    if (!Array.isArray(ext.flow)) {
      throw new Error(`Extension ${ext.number} must have a 'flow' array`);
    }

    extensions.set(ext.number, {
      number: ext.number,
      name: ext.name,
      flow: ext.flow as ActionConfig[],
      onHangup: Array.isArray(ext.onHangup) ? ext.onHangup as ActionConfig[] : undefined,
    });
  }

  return { extensions };
}

/**
 * Load a flow config from a JSON file on disk.
 */
export async function loadFlowConfig(path: string): Promise<FlowConfig> {
  const json = await Bun.file(path).json();
  return parseFlowConfig(json);
}

// ─── Config Lookup ──────────────────────────────────────────────────────────

export function hasFlowExtension(config: FlowConfig, number: string): boolean {
  return config.extensions.has(number);
}

export function getFlowExtension(config: FlowConfig, number: string): ExtensionConfig | undefined {
  return config.extensions.get(number);
}

// ─── Audio Cache ────────────────────────────────────────────────────────────

const audioCache = new Map<string, Int16Array>();

/**
 * Get PCM audio data for a file path, using a cache to avoid re-running ffmpeg.
 */
export async function getAudioData(src: string): Promise<Int16Array> {
  const cached = audioCache.get(src);
  if (cached) return cached;

  const pcm = await loadAudioFile(src);
  audioCache.set(src, pcm);
  return pcm;
}

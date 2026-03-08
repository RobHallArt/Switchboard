// Flow Action Executor
// Sequential walker that executes flow actions on a CallSession

import type { CallSession } from "./session";
import type { ActionConfig, FlowConfig } from "./config";
import { getAudioData, getFlowExtension } from "./config";
import { sendOSC } from "../osc/client";
import { textToSpeech } from "../media/tts";
import { bridgeToRealtimeAI, type RealtimeAIConfig } from "../integrations/openai-realtime";
import type { EventBus } from "../api/events";

export interface ExecutorContext {
  session: CallSession;
  config: FlowConfig;
  eventBus?: EventBus;
  bridgeToPhone?: (targetUser: string) => Promise<boolean>;
}

// ─── Main Executor ──────────────────────────────────────────────────────────

export async function executeFlow(flow: ActionConfig[], ctx: ExecutorContext): Promise<void> {
  for (const action of flow) {
    if (ctx.session.state === "ended") return;

    ctx.eventBus?.emit("call:action", {
      callId: ctx.session.id,
      actionType: action.type,
    });

    try {
      switch (action.type) {
        case "playAudio":
          await handlePlayAudio(action as { type: "playAudio"; src: string }, ctx);
          break;
        case "playTTS":
          await handlePlayTTS(action as { type: "playTTS"; text: string; voice?: string; provider?: string }, ctx);
          break;
        case "menu":
          await handleMenu(action as { type: "menu"; options: Record<string, any> }, ctx);
          break;
        case "apiCall":
          await handleApiCall(action as { type: "apiCall"; url: string; method: string; thenAction: any }, ctx);
          break;
        case "transfer":
          await handleTransfer(action as { type: "transfer"; extension: string }, ctx);
          break;
        case "oscSend":
          await handleOscSend(action as { type: "oscSend"; host: string; port: number; address: string; args: any[] }, ctx);
          break;
        case "realtimeAI":
          await handleRealtimeAI(action as unknown as RealtimeAIConfig & { type: "realtimeAI" }, ctx);
          break;
        case "hangup":
          await ctx.session.hangup();
          break;
        default:
          console.log(`[executor] Action type "${action.type}" not yet implemented, skipping`);
      }
    } catch (err) {
      console.error(`[executor] Error in action "${action.type}":`, err);
      // Continue to next action on error
    }
  }
}

// ─── Action Handlers ────────────────────────────────────────────────────────

async function handlePlayAudio(
  action: { type: "playAudio"; src: string },
  ctx: ExecutorContext
): Promise<void> {
  const pcm = await getAudioData(action.src);
  await ctx.session.playAudio(pcm);
}

async function handlePlayTTS(
  action: { type: "playTTS"; text: string; voice?: string; provider?: string },
  ctx: ExecutorContext
): Promise<void> {
  const text = interpolate(action.text, ctx.session.context);
  if (!text.trim()) return;

  const pcm = await textToSpeech(text, {
    voice: action.voice,
    provider: action.provider as any,
  });
  await ctx.session.playAudio(pcm);
}

async function handleMenu(
  action: { type: "menu"; options: Record<string, { label: string; action: { type: "sequence"; steps: ActionConfig[] } | null }> },
  ctx: ExecutorContext
): Promise<void> {
  const MAX_ATTEMPTS = 3;
  let attempts = 0;

  while (attempts < MAX_ATTEMPTS && ctx.session.state !== "ended") {
    const digit = await ctx.session.waitForDTMF(10_000);

    if (digit === null) {
      // Timeout — counts as an attempt
      attempts++;
      continue;
    }

    const option = action.options[digit];
    if (option && option.action) {
      await executeFlow(option.action.steps, ctx);
      return;
    }

    // Invalid digit — don't count against attempts
  }
}

async function handleApiCall(
  action: { type: "apiCall"; url: string; method: string; thenAction: { type: "sequence"; steps: ActionConfig[] } | null },
  ctx: ExecutorContext
): Promise<void> {
  const url = interpolate(action.url, ctx.session.context);

  const res = await fetch(url, { method: action.method || "GET" });
  let responseData: any;
  try {
    responseData = await res.json();
  } catch {
    responseData = await res.text();
  }

  ctx.session.context.response = responseData;
  ctx.session.context.statusCode = res.status;

  if (action.thenAction) {
    await executeFlow(action.thenAction.steps, ctx);
  }
}

async function handleOscSend(
  action: { type: "oscSend"; host: string; port: number; address: string; args: any[] },
  ctx: ExecutorContext
): Promise<void> {
  const address = interpolate(action.address, ctx.session.context);
  const args = (action.args || []).map((a: any) =>
    typeof a === "string" ? interpolate(a, ctx.session.context) : a
  );
  await sendOSC(action.host, action.port, address, args);
}

async function handleRealtimeAI(
  action: RealtimeAIConfig & { type: "realtimeAI" },
  ctx: ExecutorContext
): Promise<void> {
  const prompt = interpolate(action.prompt || "", ctx.session.context);
  await bridgeToRealtimeAI(
    ctx.session,
    { ...action, prompt },
    ctx.eventBus
  );
}

async function handleTransfer(
  action: { type: "transfer"; extension: string },
  ctx: ExecutorContext
): Promise<void> {
  // 1. Try flow extension first
  const targetExt = getFlowExtension(ctx.config, action.extension);
  if (targetExt) {
    await executeFlow(targetExt.flow, ctx);
    return;
  }

  // 2. Try registered phone (bridge call)
  if (ctx.bridgeToPhone) {
    const bridged = await ctx.bridgeToPhone(action.extension);
    if (!bridged) {
      console.log(`[executor] Transfer to "${action.extension}" failed (offline or rejected), skipping`);
    }
    return;
  }

  console.log(`[executor] Transfer target "${action.extension}" not found`);
}

// ─── Detached Flow Executor ─────────────────────────────────────────────────

/**
 * Execute a flow without an active call session (post-hangup actions).
 * Only supports session-independent actions: oscSend, apiCall.
 */
export async function executeDetachedFlow(
  flow: ActionConfig[],
  callContext: Record<string, any>,
  eventBus?: EventBus
): Promise<void> {
  for (const action of flow) {
    try {
      switch (action.type) {
        case "oscSend": {
          const a = action as { type: "oscSend"; host: string; port: number; address: string; args: any[] };
          const address = interpolate(a.address, callContext);
          const args = (a.args || []).map((v: any) =>
            typeof v === "string" ? interpolate(v, callContext) : v
          );
          await sendOSC(a.host, a.port, address, args);
          break;
        }
        case "apiCall": {
          const a = action as { type: "apiCall"; url: string; method: string; thenAction: any };
          const url = interpolate(a.url, callContext);
          const res = await fetch(url, { method: a.method || "GET" });
          // No thenAction support in detached mode (no session for audio/menu)
          break;
        }
        default:
          console.log(`[executor] Detached flow: action "${action.type}" not supported post-hangup, skipping`);
      }
    } catch (err) {
      console.error(`[executor] Detached flow error in "${action.type}":`, err);
    }
  }
}

// ─── Template Interpolation ─────────────────────────────────────────────────

/**
 * Replace {path.to.value} placeholders with values from context.
 * Missing keys resolve to empty string.
 */
export function interpolate(template: string, context: Record<string, any>): string {
  return template.replace(/\{([^}]+)\}/g, (_, path: string) => {
    const parts = path.split(".");
    let current: any = context;
    for (const part of parts) {
      if (current == null || typeof current !== "object") return "";
      current = current[part];
    }
    return current != null ? String(current) : "";
  });
}

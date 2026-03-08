// OpenAI Realtime API Bridge
// Connects a live phone call to OpenAI's Realtime voice API via WebSocket
// Streams G.711 audio bidirectionally — no resampling needed

import type { CallSession } from "../call/session";
import type { EventBus } from "../api/events";
import { pcmBufferToG711, ulawToPcm, alawToPcm } from "../media/audio";
import { sendOSC } from "../osc/client";
import { interpolate } from "../call/executor";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface RealtimeAIConfig {
  provider: string;
  model: string;
  prompt: string;
  voice?: string;
  tools?: ToolDef[];
}

export interface ToolDef {
  name: string;
  description: string;
  parameters: Record<string, unknown>;
  action: ToolAction;
}

/** The Switchboard action that fires when the AI calls this tool */
export type ToolAction =
  | { type: "oscSend"; host: string; port: number; address: string; args: any[] }
  | { type: "apiCall"; url: string; method: string }
  | { type: "transfer"; extension: string }
  | { type: "hangup" }
  | { type: string;[key: string]: any };

interface RealtimeEvent {
  type: string;
  [key: string]: unknown;
}

// ─── Audio Format Mapping ───────────────────────────────────────────────────

function codecToOpenAIFormat(payloadType: number): "g711_ulaw" | "g711_alaw" {
  return payloadType === 8 ? "g711_alaw" : "g711_ulaw";
}

// ─── Main Bridge ────────────────────────────────────────────────────────────

/**
 * Connect a live call to the OpenAI Realtime API.
 * Blocks until the conversation ends (hangup, error, or timeout).
 */
export async function bridgeToRealtimeAI(
  session: CallSession,
  config: RealtimeAIConfig,
  eventBus?: EventBus
): Promise<void> {
  const apiKey = process.env.OPENAI_API_KEY;
  if (!apiKey) {
    throw new Error("OPENAI_API_KEY not set — cannot use realtimeAI action");
  }

  const mediaInfo = session.getMediaInfo();
  if (!mediaInfo) {
    throw new Error("Call not active — cannot bridge to Realtime AI");
  }

  const { rtpSession, callerAddress, callerPort, codec } = mediaInfo;
  const audioFormat = codecToOpenAIFormat(codec);
  const model = config.model || "gpt-4o-realtime-preview";

  console.log(`[realtime] Connecting to OpenAI (model=${model}, format=${audioFormat})`);

  // ─── Open WebSocket ─────────────────────────────────────────────────

  const wsUrl = `wss://api.openai.com/v1/realtime?model=${encodeURIComponent(model)}`;
  const ws = new WebSocket(wsUrl, {
    headers: {
      "Authorization": `Bearer ${apiKey}`,
      "OpenAI-Beta": "realtime=v1",
    },
  } as any);

  // RTP → OpenAI state
  let wsOpen = false;
  let finished = false;

  // OpenAI → RTP state
  const ssrc = (Math.random() * 0xffffffff) >>> 0;
  let seqNum = (Math.random() * 0xffff) >>> 0;
  let rtpTimestamp = (Math.random() * 0xffffffff) >>> 0;
  let firstOutPacket = true;
  const SAMPLES_PER_PACKET = 160; // 20ms at 8kHz (G.711 = 1 byte per sample)

  // Jitter buffer: accumulate audio from OpenAI, drain at steady 20ms pace
  const outQueue: Uint8Array[] = [];
  let pacerTimer: ReturnType<typeof setInterval> | null = null;

  function appendToOutQueue(data: Uint8Array) {
    // Slice incoming audio into 160-byte packets and queue them
    let offset = 0;
    // If there's a partial packet at the end of the queue, try to fill it
    if (outQueue.length > 0) {
      const last = outQueue[outQueue.length - 1];
      if (last.length < SAMPLES_PER_PACKET) {
        const needed = SAMPLES_PER_PACKET - last.length;
        const fill = Math.min(needed, data.length);
        const merged = new Uint8Array(last.length + fill);
        merged.set(last);
        merged.set(data.subarray(0, fill), last.length);
        outQueue[outQueue.length - 1] = merged;
        offset = fill;
      }
    }

    while (offset + SAMPLES_PER_PACKET <= data.length) {
      outQueue.push(data.slice(offset, offset + SAMPLES_PER_PACKET));
      offset += SAMPLES_PER_PACKET;
    }
    // Store any remaining partial chunk
    if (offset < data.length) {
      outQueue.push(data.slice(offset));
    }

    // Start the pacer if not running
    if (!pacerTimer) startPacer();
  }

  function startPacer() {
    if (pacerTimer) return;
    pacerTimer = setInterval(() => {
      if (finished) { stopPacer(); return; }

      // Send the next full packet from the queue
      while (outQueue.length > 0) {
        const chunk = outQueue[0];
        if (chunk.length < SAMPLES_PER_PACKET) break; // partial — wait for more data
        outQueue.shift();

        const packet = {
          version: 2,
          padding: false,
          extension: false,
          marker: firstOutPacket,
          payloadType: codec,
          sequenceNumber: seqNum & 0xffff,
          timestamp: rtpTimestamp >>> 0,
          ssrc,
          payload: Buffer.from(chunk),
        };

        rtpSession.send(packet, callerAddress, callerPort);
        firstOutPacket = false;
        seqNum = (seqNum + 1) & 0xffff;
        rtpTimestamp = (rtpTimestamp + SAMPLES_PER_PACKET) >>> 0;
        return; // One packet per 20ms tick
      }

      // Queue empty — stop pacer until more audio arrives
      stopPacer();
    }, 20);
  }

  function stopPacer() {
    if (pacerTimer) {
      clearInterval(pacerTimer);
      pacerTimer = null;
    }
  }

  function flushOutQueue() {
    outQueue.length = 0;
    firstOutPacket = true;
    stopPacer();
  }

  // ─── Helpers ──────────────────────────────────────────────────────────

  function wsSend(event: RealtimeEvent) {
    if (wsOpen && ws.readyState === WebSocket.OPEN) {
      ws.send(JSON.stringify(event));
    }
  }

  function cleanup() {
    finished = true;
    stopPacer();
    if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
      ws.close();
    }
  }

  // ─── Promise that resolves when bridge ends ───────────────────────────

  return new Promise<void>((resolve, reject) => {
    // End bridge on hangup
    session.onHangup(() => {
      console.log("[realtime] Call hung up, closing bridge");
      cleanup();
      resolve();
    });

    // ─── WebSocket Event Handlers ─────────────────────────────────────

    ws.onopen = () => {
      wsOpen = true;
      console.log("[realtime] WebSocket connected");

      // Configure session
      wsSend({
        type: "session.update",
        session: {
          modalities: ["text", "audio"],
          instructions: config.prompt || "",
          voice: config.voice || "alloy",
          input_audio_format: audioFormat,
          output_audio_format: audioFormat,
          input_audio_transcription: { model: "whisper-1" },
          turn_detection: {
            type: "server_vad",
            threshold: 0.5,
            prefix_padding_ms: 300,
            silence_duration_ms: 500,
          },
          tools: (config.tools || []).map((t) => ({
            type: "function",
            name: t.name,
            description: t.description,
            parameters: t.parameters,
          })),
        },
      });

      eventBus?.emit("call:action", {
        callId: session.id,
        actionType: "realtimeAI",
        detail: "connected",
      });
    };

    ws.onmessage = (event: MessageEvent) => {
      if (finished) return;

      let data: RealtimeEvent;
      try {
        data = JSON.parse(typeof event.data === "string" ? event.data : "");
      } catch {
        return;
      }

      switch (data.type) {
        case "session.created":
        case "session.updated":
          console.log(`[realtime] ${data.type}`);
          break;

        case "response.audio.delta": {
          // OpenAI sends base64-encoded G.711 audio
          const b64 = data.delta as string;
          if (b64) {
            const audioBytes = new Uint8Array(Buffer.from(b64, "base64"));
            appendToOutQueue(audioBytes);
          }
          break;
        }

        case "response.audio.done":
          // Audio complete — pacer will drain remaining packets
          break;

        case "response.audio_transcript.delta": {
          const text = data.delta as string;
          if (text) {
            eventBus?.emit("call:action", {
              callId: session.id,
              actionType: "realtimeAI",
              detail: "transcript",
              text,
            });
          }
          break;
        }

        case "input_audio_buffer.speech_started":
          // User started talking — interrupt any playing audio
          flushOutQueue();
          break;

        case "response.function_call_arguments.done":
          handleToolCall(data, session, config, wsSend, eventBus);
          break;

        case "error": {
          const err = data.error as { message?: string; type?: string };
          console.error(`[realtime] API error: ${err?.message || JSON.stringify(err)}`);
          eventBus?.emit("call:action", {
            callId: session.id,
            actionType: "realtimeAI",
            detail: "error",
            error: err?.message,
          });
          break;
        }

        case "response.done": {
          // Check if response status indicates the conversation should end
          const response = data.response as { status?: string } | undefined;
          if (response?.status === "failed" || response?.status === "cancelled") {
            console.log(`[realtime] Response ${response.status}`);
          }
          break;
        }
      }
    };

    ws.onerror = (err: Event) => {
      console.error("[realtime] WebSocket error:", err);
      cleanup();
      reject(new Error("OpenAI Realtime WebSocket error"));
    };

    ws.onclose = (event: CloseEvent) => {
      console.log(`[realtime] WebSocket closed (code=${event.code})`);
      wsOpen = false;
      if (!finished) {
        finished = true;
        resolve();
      }
    };

    // ─── RTP → OpenAI (caller audio) ───────────────────────────────────

    rtpSession.onPacket((packet) => {
      if (finished || !wsOpen) return;

      // Skip DTMF telephone-event packets
      if (packet.payloadType !== codec) return;

      // Send raw G.711 audio as base64 to OpenAI
      const b64 = Buffer.from(packet.payload).toString("base64");
      wsSend({
        type: "input_audio_buffer.append",
        audio: b64,
      });
    });
  });
}

// ─── Tool Call Handler ──────────────────────────────────────────────────────

/**
 * When OpenAI calls a tool, we:
 * 1. Put the AI's arguments into session.context.tool (so {tool.brightness} works)
 * 2. Find the matching ToolDef from config
 * 3. Execute its Switchboard action with template interpolation
 * 4. Return the result to OpenAI
 */
async function handleToolCall(
  event: RealtimeEvent,
  session: CallSession,
  config: RealtimeAIConfig,
  wsSend: (e: RealtimeEvent) => void,
  eventBus?: EventBus
): Promise<void> {
  const callId = event.call_id as string;
  const name = event.name as string;
  const argsStr = event.arguments as string;

  console.log(`[realtime] Tool call: ${name}(${argsStr})`);

  let args: Record<string, any> = {};
  try {
    args = JSON.parse(argsStr || "{}");
  } catch {
    console.error("[realtime] Failed to parse tool arguments");
  }

  // Make AI arguments available for template interpolation as {tool.key}
  session.context.tool = args;

  eventBus?.emit("call:action", {
    callId: session.id,
    actionType: "realtimeAI",
    detail: "tool_call",
    toolName: name,
    toolArgs: args,
  });

  const toolDef = config.tools?.find((t) => t.name === name);
  let result: string;

  try {
    if (!toolDef?.action) {
      result = JSON.stringify({ ok: true, received: args });
    } else {
      result = await executeToolAction(toolDef.action, session, args);
    }
  } catch (err: any) {
    console.error(`[realtime] Tool "${name}" error:`, err.message);
    result = JSON.stringify({ error: err.message });
  }

  // Send tool result back to OpenAI
  wsSend({
    type: "conversation.item.create",
    item: {
      type: "function_call_output",
      call_id: callId,
      output: result,
    },
  });

  // Trigger response generation after tool result
  wsSend({ type: "response.create" });
}

/**
 * Execute a Switchboard action as a tool handler.
 * Template strings like {tool.brightness} are interpolated with AI arguments.
 */
async function executeToolAction(
  action: ToolAction,
  session: CallSession,
  args: Record<string, any>
): Promise<string> {
  const ctx = session.context;

  switch (action.type) {
    case "oscSend": {
      const address = interpolate(action.address, ctx);
      const oscArgs = (action.args || []).map((a: any) =>
        typeof a === "string" ? interpolate(a, ctx) : a
      );
      await sendOSC(action.host, action.port, address, oscArgs);
      return JSON.stringify({ ok: true, action: "oscSend", address });
    }

    case "apiCall": {
      const url = interpolate(action.url, ctx);
      const res = await fetch(url, {
        method: action.method || "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(args),
      });
      const body = await res.text();
      // Store API response for downstream interpolation
      try { ctx.response = JSON.parse(body); } catch { ctx.response = body; }
      return body;
    }

    case "transfer": {
      const ext = interpolate(action.extension, ctx);
      return JSON.stringify({ ok: true, action: "transfer", extension: ext });
    }

    case "hangup": {
      await session.hangup();
      return JSON.stringify({ ok: true, action: "hangup" });
    }

    default:
      return JSON.stringify({ ok: true, action: action.type, received: args });
  }
}

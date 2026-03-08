// CallSession — Server-side SIP UAS + RTP owner for a single call
// Manages SDP negotiation, audio playback, and DTMF detection

import type { SIPRequest } from "../sip/parser";
import {
  createResponse,
  setHeader,
  getHeader,
  parseNameAddr,
  generateTag,
  generateBranch,
} from "../sip/parser";
import type { Transport, RemoteInfo } from "../sip/transport";
import { parseSDP, generateSDP, negotiateCodec } from "../media/sdp";
import { createRTPSession, type RTPSession } from "../media/rtp";
import { parseDTMFEvent, dtmfEventToChar } from "../media/dtmf";
import { streamAudioToRTP } from "../media/audio";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface CallSession {
  readonly id: string;            // SIP Call-ID
  readonly callerId: string;      // From header user part
  readonly calledNumber: string;  // Dialed extension
  state: "ringing" | "active" | "ended";
  context: Record<string, any>;   // Shared state for template interpolation

  answer(): Promise<void>;
  playAudio(pcmData: Int16Array): Promise<void>;
  waitForDTMF(timeoutMs?: number): Promise<string | null>;
  receiveDTMF(digit: string): void;
  hangup(): Promise<void>;
  cleanup(): void;
  onHangup(handler: () => void): void;
  getMediaInfo(): { rtpSession: RTPSession; callerAddress: string; callerPort: number; codec: number } | null;
}

export interface CreateCallSessionParams {
  invite: SIPRequest;
  callerRemote: RemoteInfo;
  transport: Transport;
  serverHost: string;
  serverPort: number;
}

// ─── Factory ────────────────────────────────────────────────────────────────

export async function createCallSession(params: CreateCallSessionParams): Promise<CallSession> {
  const { invite, callerRemote, transport, serverHost, serverPort } = params;

  const callId = getHeader(invite, "Call-ID") || "";
  const fromHeader = getHeader(invite, "From") || "";
  const fromAddr = parseNameAddr(fromHeader);
  const callerId = fromAddr.uri.user || "";
  const toHeader = getHeader(invite, "To") || "";

  // Extract dialed number from Request-URI
  const uriMatch = invite.uri.match(/sip:([^@]+)@/);
  const calledNumber = uriMatch ? uriMatch[1] : "";

  // Generate a To tag for our responses
  const toTag = generateTag();

  let state: "ringing" | "active" | "ended" = "ringing";
  const context: Record<string, any> = {};
  const hangupHandlers: (() => void)[] = [];

  // RTP state
  let rtpSession: RTPSession | null = null;
  let callerRTPAddress = "";
  let callerRTPPort = 0;
  let negotiatedPT = 0;
  let telephoneEventPT: number | undefined;

  // DTMF queue and pending waiter
  const dtmfQueue: string[] = [];
  let dtmfResolver: ((digit: string | null) => void) | null = null;
  let lastDTMFTimestamp = -1; // Dedup redundant RFC 2833 end-of-event packets

  // Abort signal for playback
  const abortSignal = { aborted: false };

  // ─── CSeq tracking ──────────────────────────────────────────────────
  const inviteCSeqNum = parseInt((getHeader(invite, "CSeq") || "1").split(" ")[0], 10);
  let localCSeq = inviteCSeqNum;

  // ─── answer() ─────────────────────────────────────────────────────────

  async function answer(): Promise<void> {
    if (state !== "ringing") return;

    // 1. Parse caller's SDP
    const callerSDP = parseSDP(invite.body);
    callerRTPAddress = callerSDP.ip;
    callerRTPPort = callerSDP.port;
    telephoneEventPT = callerSDP.telephoneEvent;

    // 2. Negotiate codec (PCMU=0 or PCMA=8)
    const codec = negotiateCodec(callerSDP, [0, 8]);
    if (!codec) {
      // No compatible codec — send 488
      const resp = createResponse(invite, 488, "Not Acceptable Here");
      setHeader(resp, "To", toHeader.includes(";tag=") ? toHeader : `${toHeader};tag=${toTag}`);
      transport.send(resp, callerRemote);
      state = "ended";
      return;
    }
    negotiatedPT = codec.payloadType;

    // 3. Allocate RTP session
    rtpSession = await createRTPSession();

    // 4. Generate answer SDP
    const answerSDP = generateSDP(
      serverHost,
      rtpSession.localPort,
      [codec],
      telephoneEventPT
    );

    // 5. Build 200 OK
    const resp = createResponse(invite, 200, "OK");
    setHeader(resp, "To", toHeader.includes(";tag=") ? toHeader : `${toHeader};tag=${toTag}`);
    setHeader(resp, "Contact", `<sip:${calledNumber}@${serverHost}:${serverPort}>`);
    setHeader(resp, "Content-Type", "application/sdp");
    setHeader(resp, "Content-Length", Buffer.byteLength(answerSDP, "utf-8").toString());
    resp.body = answerSDP;

    // 6. Send 200 OK
    transport.send(resp, callerRemote);

    // 7. Register DTMF handler on RTP session
    rtpSession.onPacket((packet) => {
      if (telephoneEventPT !== undefined && packet.payloadType === telephoneEventPT) {
        const dtmf = parseDTMFEvent(packet.payload);
        if (dtmf.endOfEvent) {
          // Dedup: RFC 2833 sends end-of-event multiple times with same timestamp
          if (packet.timestamp === lastDTMFTimestamp) return;
          lastDTMFTimestamp = packet.timestamp;
          const char = dtmfEventToChar(dtmf.event);
          console.log(`[session] DTMF received via RTP: ${char}`);
          if (dtmfResolver) {
            const resolve = dtmfResolver;
            dtmfResolver = null;
            resolve(char);
          } else {
            dtmfQueue.push(char);
          }
        }
      }
    });

    // 8. Active
    state = "active";
  }

  // ─── playAudio() ──────────────────────────────────────────────────────

  async function playAudioFn(pcmData: Int16Array): Promise<void> {
    if (state !== "active" || !rtpSession) return;

    await streamAudioToRTP(
      pcmData,
      rtpSession,
      { address: callerRTPAddress, port: callerRTPPort },
      negotiatedPT,
      abortSignal
    );
  }

  // ─── waitForDTMF() ────────────────────────────────────────────────────

  function waitForDTMF(timeoutMs: number = 10_000): Promise<string | null> {
    if (state === "ended") return Promise.resolve(null);

    // Return queued digit immediately
    if (dtmfQueue.length > 0) {
      return Promise.resolve(dtmfQueue.shift()!);
    }

    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout>;

      dtmfResolver = (digit: string | null) => {
        clearTimeout(timer);
        resolve(digit);
      };

      timer = setTimeout(() => {
        if (dtmfResolver === resolve as any) {
          dtmfResolver = null;
        }
        resolve(null);
      }, timeoutMs);
    });
  }

  // ─── receiveDTMF() — for SIP INFO DTMF injection ───────────────────────

  function receiveDTMF(digit: string): void {
    if (state === "ended") return;
    console.log(`[session] DTMF received via SIP INFO: ${digit}`);
    if (dtmfResolver) {
      const resolve = dtmfResolver;
      dtmfResolver = null;
      resolve(digit);
    } else {
      dtmfQueue.push(digit);
    }
  }

  // ─── hangup() ─────────────────────────────────────────────────────────

  async function hangup(): Promise<void> {
    if (state === "ended") return;

    // Build BYE request
    localCSeq++;
    const bye: SIPRequest = {
      type: "request",
      method: "BYE",
      uri: `sip:${callerId}@${callerRemote.address}:${callerRemote.port}`,
      version: "SIP/2.0",
      headers: new Map(),
      body: "",
    };

    const branch = generateBranch();
    setHeader(bye, "Via", `SIP/2.0/UDP ${serverHost}:${serverPort};branch=${branch};rport`);
    setHeader(bye, "From", getHeader(invite, "To") || "");
    // Add our tag to From (we are the UAS now sending BYE)
    const fromVal = getHeader(bye, "From") || "";
    if (!fromVal.includes(";tag=")) {
      setHeader(bye, "From", `${fromVal};tag=${toTag}`);
    }
    setHeader(bye, "To", getHeader(invite, "From") || "");
    setHeader(bye, "Call-ID", callId);
    setHeader(bye, "CSeq", `${localCSeq} BYE`);
    setHeader(bye, "Max-Forwards", "70");
    setHeader(bye, "Content-Length", "0");

    transport.send(bye, callerRemote);
    cleanup();
  }

  // ─── cleanup() ────────────────────────────────────────────────────────

  function cleanup(): void {
    if (state === "ended") return;
    state = "ended";
    abortSignal.aborted = true;

    // Close RTP session
    if (rtpSession) {
      rtpSession.close();
      rtpSession = null;
    }

    // Resolve any pending DTMF waiter
    if (dtmfResolver) {
      dtmfResolver(null);
      dtmfResolver = null;
    }

    // Fire hangup handlers
    for (const handler of hangupHandlers) {
      handler();
    }
  }

  // ─── onHangup() ───────────────────────────────────────────────────────

  function onHangup(handler: () => void): void {
    hangupHandlers.push(handler);
  }

  function getMediaInfo() {
    if (state !== "active" || !rtpSession) return null;
    return {
      rtpSession,
      callerAddress: callerRTPAddress,
      callerPort: callerRTPPort,
      codec: negotiatedPT,
    };
  }

  return {
    get id() { return callId; },
    get callerId() { return callerId; },
    get calledNumber() { return calledNumber; },
    get state() { return state; },
    set state(s) { state = s; },
    context,
    answer,
    playAudio: playAudioFn,
    waitForDTMF,
    receiveDTMF,
    hangup,
    cleanup,
    onHangup,
    getMediaInfo,
  };
}

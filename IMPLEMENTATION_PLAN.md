# Switchboard — Implementation Plan

A lightweight SIP server and visual flow editor for creating interactive telephone experiences, designed for artists and art installations.

---

## Progress Summary

| Phase | Status | Notes |
|-------|--------|-------|
| **Phase 1** — SIP Core | ✅ COMPLETE | Parser, transport, registrar, dialog, router all implemented |
| **Phase 2** — Media Engine | ✅ COMPLETE | RTP, SDP, audio playback, DTMF, TTS all implemented |
| **Phase 3** — Flow Runtime | ✅ COMPLETE | Config loader, CallSession, executor, router integration |
| **Phase 4** — OSC Integration | ✅ COMPLETE | Send only; receive deferred |
| **Phase 5** — Audio Bridge | ❌ NOT STARTED | RTP relay and WebSocket bridge not implemented |
| **Phase 6** — OpenAI Realtime | ✅ COMPLETE | WebSocket bridge with bidirectional G.711 audio, VAD, tool calls |
| **Phase 7** — SIP Trunk Client | ❌ NOT STARTED | No trunk.ts file exists |
| **Phase 8** — UI Server & Live Connection | ✅ COMPLETE | HTTP API + WebSocket events fully working |
| **Phase 9** — Polish | 🟨 PARTIAL | API-based config reload works; audio manager, simulator, debug UI not started |
| **Unplanned** — UI Flow Editor | ✅ COMPLETE | Full drag-drop visual flow editor (not in original plan) |
| **Unplanned** — Test Suite | ✅ COMPLETE | 8 test files covering parser, RTP, SDP, media, config, executor, OSC, API |
| **Unplanned** — onHangup Hooks | ✅ COMPLETE | Extension config supports `onHangup` action array |

---

## Architecture Overview

```
┌─────────────────────────────────────────────────────┐
│                  Switchboard UI                      │
│            (React / Vite / localhost)                 │
│                                                      │
│  ┌────────────┐  ┌────────────┐  ┌───────────────┐  │
│  │ Extension   │  │  Flow      │  │  Properties   │  │
│  │ Sidebar     │  │  Canvas    │  │  Panel        │  │
│  └────────────┘  └────────────┘  └───────────────┘  │
└──────────────────────┬──────────────────────────────┘
                       │ HTTP/WebSocket (config + live state)
                       ▼
┌─────────────────────────────────────────────────────┐
│                Switchboard Server                     │
│                   (Bun / TypeScript)                  │
│                                                      │
│  ┌──────────┐  ┌───────────┐  ┌──────────────────┐  │
│  │ SIP Core │  │  Flow     │  │  Media Engine    │  │
│  │          │  │  Runtime  │  │                  │  │
│  │ Parser   │  │           │  │  RTP send/recv   │  │
│  │ Transport│  │ Actions   │  │  DTMF detection  │  │
│  │ Registrar│  │ CallSess. │  │  Audio encode    │  │
│  │ Dialog   │  │ Extension │  │  Audio bridge    │  │
│  └──────────┘  └───────────┘  └──────────────────┘  │
│                                                      │
│  ┌──────────┐  ┌───────────┐  ┌──────────────────┐  │
│  │ SIP Trunk│  │  OSC      │  │  OpenAI Realtime │  │
│  │ Client   │  │  Client   │  │  Bridge          │  │
│  └──────────┘  └───────────┘  └──────────────────┘  │
└─────────────────────────────────────────────────────┘
```

---

## Phase 1 — SIP Core ✅ COMPLETE

The foundation. A minimal SIP implementation that can register phones and route calls between them on a local network.

**Implemented files:**
- `src/sip/parser.ts` (598 LOC) — Full RFC 3261 parser with compact headers, Via/URI parsing
- `src/sip/transport.ts` (136 LOC) — UDP transport on port 5060
- `src/sip/registrar.ts` (228 LOC) — Registration tracking with expiry cleanup
- `src/sip/dialog.ts` (206 LOC) — Dialog/transaction state machine
- `src/sip/router.ts` (1,021 LOC) — Call routing, B2BUA for flow intercept, proxy forwarding
- Tests: `test/parser.test.ts`

### 1.1 SIP Message Parser ✅

**Goal:** Parse and serialize SIP messages (requests and responses).

**Details:**
- SIP messages are text-based, similar to HTTP. A request has a request line (`INVITE sip:201@192.168.1.10 SIP/2.0`), headers, an empty line, and an optional body (usually SDP).
- Build a `SIPMessage` type that covers both requests and responses.
- Parse into a structured object with method, URI, status code, headers (as a Map with case-insensitive keys), and raw body.
- Headers to handle specifically: `Via`, `From`, `To`, `Call-ID`, `CSeq`, `Contact`, `Content-Type`, `Content-Length`, `Max-Forwards`, `Route`, `Record-Route`.
- The `Via` header contains the branch parameter which is the transaction ID.

**Types:**
```typescript
type SIPMessage = {
  type: 'request' | 'response'
  method?: string            // INVITE, REGISTER, ACK, BYE, CANCEL, OPTIONS
  uri?: string               // Request-URI
  statusCode?: number        // 200, 404, etc.
  reasonPhrase?: string      // OK, Not Found, etc.
  headers: Map<string, string[]>
  body: string
}
```

**Key functions:**
- `parseSIPMessage(raw: Buffer): SIPMessage`
- `serializeSIPMessage(msg: SIPMessage): Buffer`
- `getHeader(msg, name): string | undefined` — case-insensitive lookup
- `parseVia(header: string): { host, port, branch, transport }`
- `parseNameAddr(header: string): { displayName, uri, params }` — for From/To/Contact
- `parseURI(uri: string): { scheme, user, host, port, params }`

**References:**
- RFC 3261 §7 — SIP message structure
- RFC 3261 §25 — BNF grammar (useful for edge cases)

**Testing:**
- Parse sample INVITE, REGISTER, 200 OK, and BYE messages.
- Round-trip: parse → serialize → parse should produce identical output.
- Test with real captures from Wireshark if possible.

---

### 1.2 UDP Transport Layer ✅

**Goal:** Send and receive SIP messages over UDP.

**Details:**
- Use `Bun.udp()` to create a UDP socket bound to port 5060 (standard SIP).
- Incoming packets are parsed via the SIP parser and dispatched to the appropriate handler.
- Outgoing messages are serialized and sent to the destination from the parsed `Via` or `Contact` header.
- SIP over UDP has its own retransmission logic (RFC 3261 §17). For a local art installation, you can start without retransmission and add it later if you encounter reliability issues.

**Key functions:**
- `startTransport(port: number): UDPTransport`
- `transport.send(msg: SIPMessage, host: string, port: number)`
- `transport.onMessage(callback: (msg: SIPMessage, rinfo: RemoteInfo) => void)`

**Notes:**
- SIP messages can exceed a single UDP packet (>1500 bytes, especially with SDP). In practice, for local calls they almost always fit. If you later need TCP, Bun has `Bun.listen()` for TCP.
- Log all raw messages during development — SIP debugging is 90% reading packet traces.

---

### 1.3 Registrar ✅

**Goal:** Track which SIP phones are online and what their network address is.

**Details:**
- Phones send `REGISTER` requests to announce their presence. The `Contact` header contains their reachable address. The `Expires` header (or expires param) says how long the registration is valid (typically 3600 seconds).
- Store registrations in a `Map<string, Registration>` keyed by the Address of Record (AOR), which is the `To` header URI.
- Respond with `200 OK` to valid registrations.
- For an art installation, skip authentication entirely (no `401 Unauthorized` / digest auth). Just accept all registrations.
- Periodically clean up expired registrations.

**Types:**
```typescript
type Registration = {
  aor: string          // sip:201@switchboard
  contact: string      // sip:201@192.168.1.42:5060
  expires: number      // timestamp when this expires
  userAgent?: string
}
```

**Key functions:**
- `handleRegister(msg: SIPMessage, rinfo): SIPMessage` — returns 200 OK
- `lookupRegistration(aor: string): Registration | null`
- `getRegisteredDevices(): Registration[]`

---

### 1.4 Dialog & Transaction Management ✅

**Goal:** Track ongoing calls and match requests to responses.

**Details:**
- A SIP dialog is identified by: `Call-ID` + `From` tag + `To` tag. This triple is unique per call.
- A transaction is identified by the `Via` branch parameter + method. Responses are matched to their originating request via this.
- For a minimal implementation, track dialogs in a `Map<string, Dialog>` and use the dialog to route in-dialog requests (ACK, BYE, re-INVITE).

**Types:**
```typescript
type Dialog = {
  id: string                // callId + fromTag + toTag
  callId: string
  fromTag: string
  toTag: string
  state: 'early' | 'confirmed' | 'terminated'
  caller: { uri: string, contact: string }
  callee: { uri: string, contact: string }
  localSDP?: string
  remoteSDP?: string
  createdAt: number
}
```

---

### 1.5 Call Routing (Proxy/B2BUA) ✅

**Goal:** When phone A calls extension 201, deliver the INVITE to phone B registered as 201.

**Details:**
- On receiving an INVITE, extract the target from the Request-URI.
- Look up the target in the registrar.
- Two approaches:
  - **Proxy mode:** Forward the INVITE to the registered contact, adjusting Via headers. Simpler but less control over media.
  - **B2BUA mode:** Terminate the incoming call leg and create a new outgoing call leg. More complex but gives full control over both sides. **Recommended for Switchboard** because the flow runtime needs to intercept and control calls.
- In B2BUA mode, you maintain two separate dialogs (one with each phone) and bridge them.

**For Phase 1, implement basic proxy-style routing** to get phones talking to each other. The B2BUA refactor happens in Phase 3 when the flow runtime needs media control.

---

## Phase 2 — Media Engine ✅ COMPLETE

**Implemented files:**
- `src/media/rtp.ts` (216 LOC) — RTP packet parse/serialize, SSRC/seq/timestamp tracking
- `src/media/sdp.ts` (200 LOC) — SDP parsing, codec negotiation (PCMU/PCMA + telephone-event)
- `src/media/audio.ts` (186 LOC) — G.711 µ-law encode/decode with lookup tables, ffmpeg-based file loading, audio cache
- `src/media/dtmf.ts` (53 LOC) — RFC 2833 event parsing with end-of-event dedup
- `src/media/tts.ts` — TTS with OpenAI API + system fallback (macOS `say` / Linux `espeak-ng`), memory + disk caching
- Tests: `test/rtp.test.ts`, `test/sdp.test.ts`, `test/media.test.ts`, `test/tts.test.ts`

### 2.1 RTP Basics ✅

**Goal:** Send and receive RTP audio streams.

**Details:**
- RTP runs over UDP. Each call leg has its own pair of RTP ports (one for audio, one for RTCP control — RTCP can be ignored initially).
- RTP packet structure: 12-byte header + payload. Key fields: payload type (tells you the codec), sequence number, timestamp, SSRC (stream identifier).
- Allocate RTP ports from a configured range (e.g., 10000–20000). Each call consumes one port.

**Types:**
```typescript
type RTPPacket = {
  version: number       // always 2
  padding: boolean
  extension: boolean
  marker: boolean
  payloadType: number   // 0 = PCMU, 8 = PCMA, 101 = telephone-event
  sequenceNumber: number
  timestamp: number
  ssrc: number
  payload: Buffer
}
```

**Key functions:**
- `parseRTPPacket(data: Buffer): RTPPacket`
- `serializeRTPPacket(packet: RTPPacket): Buffer`
- `createRTPSession(localPort: number): RTPSession`
- `rtpSession.send(packet: RTPPacket, host: string, port: number)`
- `rtpSession.onPacket(callback: (packet: RTPPacket) => void)`

**References:**
- RFC 3550 — RTP

---

### 2.2 SDP Parsing & Negotiation ✅

**Goal:** Parse SDP offers/answers to determine media parameters for each call.

**Details:**
- SDP is the body of INVITE and 200 OK messages. It describes what codecs are supported and where to send media.
- Key fields to extract: media IP (`c=` line), media port (`m=` line), codec list (`a=rtpmap:` lines), and telephone-event payload type.
- For the offer/answer model: the caller sends an SDP offer in the INVITE, the callee responds with an SDP answer in the 200 OK. Each side then sends RTP to the address/port specified by the other.

**Types:**
```typescript
type SDPInfo = {
  ip: string
  port: number
  codecs: { payloadType: number, name: string, clockRate: number }[]
  telephoneEvent?: { payloadType: number }
}
```

**Key functions:**
- `parseSDP(body: string): SDPInfo`
- `generateSDP(localIP: string, localPort: number, codecs: Codec[]): string`
- `negotiateCodec(offer: SDPInfo, supported: Codec[]): Codec | null`

---

### 2.3 Audio File Playback ✅

**Goal:** Play .wav and .mp3 files as RTP audio into a call.

**Details:**
- Load the audio file and convert to the target codec format (G.711 µ-law for PCMU, payload type 0).
- G.711 µ-law: 8000 Hz sample rate, 8 bits per sample, 1 channel. Each RTP packet typically carries 20ms of audio = 160 samples = 160 bytes.
- Send packets at a steady 20ms interval using a timer. Increment the RTP timestamp by 160 per packet and the sequence number by 1.
- Use ffmpeg (shelling out via Bun) or a library to decode mp3/wav to raw PCM, then apply µ-law encoding. The µ-law encoding itself is a simple lookup table (only 256 entries).

**Key functions:**
- `loadAudioFile(path: string): Promise<Buffer>` — returns raw PCM 8kHz mono 16-bit
- `pcmToUlaw(samples: Int16Array): Uint8Array`
- `streamAudioToRTP(pcmData: Buffer, rtpSession: RTPSession, dest: { host, port }): Promise<void>`

---

### 2.4 DTMF Detection ✅

**Goal:** Detect keypad presses from the caller.

**Details:**
- RFC 2833 defines DTMF as RTP telephone-event payloads. The payload type is negotiated via SDP (usually 101).
- Each DTMF event is sent as 3+ RTP packets: start packets and end packet (with the `E` bit set). The payload contains: event code (0-15 mapping to 0-9, *, #, A-D), volume, and duration.
- Watch incoming RTP for the negotiated telephone-event payload type. On detecting an end packet, emit the digit.

**Key functions:**
- `parseDTMFEvent(payload: Buffer): { event: number, endOfEvent: boolean, volume: number, duration: number }`
- `dtmfEventToChar(event: number): string` — maps 0→'0', 10→'*', 11→'#', etc.
- Wire into `CallSession.waitForDTMF()`

---

### 2.5 Text-to-Speech Integration ✅

**Goal:** Convert text to audio that can be played into a call.

**Details:**
- Options (pick one or make configurable):
  - **Local:** Use `espeak-ng` or `piper` (fast, free, no network needed, lower quality).
  - **Cloud:** OpenAI TTS API, Google Cloud TTS, or ElevenLabs (higher quality, requires internet, costs money).
- The TTS system produces audio (typically mp3 or wav). Feed it through the same audio playback pipeline from 2.3.
- Cache TTS results to avoid re-generating the same text.

**Key functions:**
- `textToSpeech(text: string, options?: TTSOptions): Promise<Buffer>` — returns PCM audio
- Consider a `TTSProvider` interface so users can swap providers.

---

## Phase 3 — Flow Runtime ✅ COMPLETE

This is the core of Switchboard — the engine that executes the visual flows built in the UI.

**Implemented:**
- `src/call/config.ts` — Config loader, extension lookup, audio cache
- `src/call/session.ts` — CallSession UAS: SDP answer, RTP, DTMF (RFC 2833 + SIP INFO), playback with abort
- `src/call/executor.ts` — Flow walker: playAudio, menu, apiCall, transfer, hangup, interpolate()
- Router integration: flow intercept in handleInvite, ACK/BYE/CANCEL/INFO handling for flow sessions
- `src/index.ts` — Loads FLOW_CONFIG env var on startup
- Tests: `test/config.test.ts` (14), `test/executor.test.ts` (18)

### 3.1 Configuration Loader

**Goal:** Load extension definitions from JSON (exported by the UI).

**Details:**
- Read JSON config file on startup, and accept live updates via the HTTP API.
- Validate the structure: each extension needs a number, name, and a flow (array of actions).
- Build an `ExtensionMap` from the config.

**Types:**
```typescript
type ExtensionConfig = {
  number: string
  name: string
  flow: ActionConfig[]
}

type ActionConfig =
  | { type: 'playAudio', src: string }
  | { type: 'playTTS', text: string }
  | { type: 'menu', options: Record<string, { label: string, action: ActionConfig[] }> }
  | { type: 'apiCall', url: string, method: string, headers?: Record<string, string>, then: ActionConfig[] }
  | { type: 'oscSend', host: string, port: number, address: string, args: any[] }
  | { type: 'audioBridge', source: AudioSourceConfig, direction: string, until: string }
  | { type: 'realtimeAI', provider: string, model: string, prompt: string, tools?: any[] }
  | { type: 'transfer', extension: string }
  | { type: 'hangup' }
```

---

### 3.2 CallSession Abstraction

**Goal:** Wrap a SIP dialog + RTP session into a clean interface that the flow runtime uses.

**Details:**
- Created when an INVITE is received (or when the trunk delivers an inbound call).
- Owns the SIP dialog state and the RTP session for this call.
- Provides high-level methods that the action executor calls.
- Emits events for DTMF, hangup, errors.

**Interface:**
```typescript
interface CallSession {
  id: string
  callerId: string
  calledNumber: string
  state: 'ringing' | 'active' | 'ended'
  context: Record<string, any>    // shared state across actions (e.g., API responses)

  answer(): Promise<void>
  streamAudio(source: string | Buffer): Promise<void>
  waitForDTMF(options?: { timeout: number }): Promise<string>
  bridgeExternalAudio(source: AudioSource): Promise<void>
  end(): Promise<void>

  on(event: 'dtmf', handler: (digit: string) => void): void
  on(event: 'hangup', handler: () => void): void
}
```

---

### 3.3 Action Executor

**Goal:** The recursive engine that walks through a flow and executes each action.

**Details:**
- This is the `executeAction(action, callSession)` function from our earlier design.
- Each action type has a handler. The executor dispatches based on `action.type`.
- Actions are executed sequentially within a sequence. Menu actions block until DTMF input, then recurse into the selected branch.
- The `CallSession.context` object is available to all actions for passing data (e.g., API response → TTS text via template interpolation).
- Handle errors gracefully — if an API call fails, log it and move to the next action rather than crashing the call.

**Template interpolation:**
- Text fields (like `playTTS.text`) can contain `{response.field}` placeholders.
- After an `apiCall`, store the response in `callSession.context.response`.
- Before executing an action, interpolate any template strings against the context.

```typescript
function interpolate(template: string, context: Record<string, any>): string {
  return template.replace(/\{([^}]+)\}/g, (_, path) => {
    return path.split('.').reduce((obj, key) => obj?.[key], context) ?? ''
  })
}
```

---

### 3.4 Incoming Call Router

**Goal:** When a call comes in, determine which extension's flow to execute.

**Details:**
- Extract the dialed number from the INVITE Request-URI.
- Look up the extension in the config.
- If found, create a CallSession and start executing the flow.
- If not found, respond with `404 Not Found`.
- For trunk calls (from the outside), route to a designated "main" extension (e.g., 100).

---

## Phase 4 — OSC Integration ✅ COMPLETE (send only; receive deferred)

**Implemented:**
- `src/osc/client.ts` — Pure OSC 1.0 binary encoder (int32/float32/string/blob/bool), lazy UDP socket, fire-and-forget sendOSC()
- `src/call/executor.ts` — oscSend action handler with template interpolation on address + string args
- Tests: `test/osc.test.ts` (12)
- OSC Receive (4.2) deferred — can be added when needed for bidirectional installation communication

---

## Phase 5 — Audio Bridge ❌ NOT STARTED

### 5.1 RTP-to-RTP Bridge

**Goal:** Connect the caller's audio to an external RTP source (e.g., from Max/MSP, SuperCollider, or any audio application that can send/receive RTP).

**Details:**
- The `audioBridge` action opens a local RTP port and starts forwarding packets.
- **Receive mode:** Packets from the external source are forwarded to the caller. The caller hears the installation.
- **Send mode:** The caller's RTP packets are forwarded to the external source. The installation hears the caller.
- **Bidirectional:** Both directions simultaneously.
- Rewrite RTP headers (SSRC, sequence numbers, timestamps) when forwarding to avoid confusing the receiving end.
- The `until` condition controls when the bridge ends: DTMF keypress, hangup, or timeout.

**Key functions:**
- `createAudioBridge(callSession: CallSession, source: AudioSourceConfig, direction: string): AudioBridge`
- `audioBridge.start(): Promise<void>`
- `audioBridge.stop(): void`

---

### 5.2 WebSocket Audio Bridge

**Goal:** Bridge call audio to/from a WebSocket connection (needed for the OpenAI Realtime API and potentially other web-based audio systems).

**Details:**
- Open a WebSocket connection to the target URL.
- Convert incoming RTP audio (G.711 µ-law) to the format expected by the WebSocket endpoint (usually 16-bit PCM at 24kHz for OpenAI).
- Convert audio received over WebSocket back to G.711 µ-law and send as RTP to the caller.
- Handle WebSocket lifecycle (connect, reconnect, close).

---

## Phase 6 — OpenAI Realtime API Bridge ✅ COMPLETE

**Implemented files:**
- `src/integrations/openai-realtime.ts` — WebSocket bridge to OpenAI Realtime API
  - Bidirectional G.711 audio (µ-law or A-law) — no resampling needed
  - Server VAD for turn detection
  - Tool/function call execution (oscSend, apiCall handlers)
  - Interruption handling (drops queued audio when user speaks)
  - Whisper transcription of user input
- Executor handler: `realtimeAI` action with template interpolation on prompt
- UI: Voice selector, model, system prompt configuration

### 6.1 Session Management

**Goal:** Connect a call to the OpenAI Realtime API for AI voice conversations.

**Details:**
- Open a WebSocket to `wss://api.openai.com/v1/realtime`.
- Send a `session.create` event with the model, system prompt, and any tools defined in the action config.
- Stream caller audio → OpenAI as `input_audio_buffer.append` events.
- Receive `response.audio.delta` events → decode → convert to G.711 → send as RTP to caller.
- Handle tool calls: when OpenAI wants to call a tool, execute it (e.g., send an OSC message) and return the result.

**Audio format conversion:**
- OpenAI expects: base64-encoded PCM16 at 24kHz.
- Caller sends: G.711 µ-law at 8kHz.
- Conversion pipeline: µ-law → 16-bit PCM → resample 8kHz → 24kHz → base64.
- Reverse for the other direction.
- Resampling can be done with simple linear interpolation for acceptable quality, or use a small resampling library.

### 6.2 Tool Execution

**Goal:** When the AI wants to trigger something (e.g., activate a sculpture), execute the tool and return the result.

**Details:**
- Tools are defined in the `realtimeAI` action config.
- Map tool names to handlers. Built-in handlers could include: `oscSend`, `apiCall`, `transfer`.
- On receiving a `response.function_call_arguments.done` event, look up the tool, execute it, and send a `conversation.item.create` event with the tool result.

---

## Phase 7 — SIP Trunk Client ❌ NOT STARTED

### 7.1 Outbound Registration

**Goal:** Register with a SIP trunk provider so external calls can reach Switchboard.

**Details:**
- Act as a SIP UAC (User Agent Client) and send REGISTER to the trunk provider.
- This requires digest authentication (RFC 2617) — the one place you can't skip auth.
- Maintain registration by re-registering before expiry (typically every 60-300 seconds).
- Use TCP or TLS transport to maintain a persistent connection (avoids NAT issues).

**Configuration:**
```typescript
type TrunkConfig = {
  provider: string          // display name
  host: string              // e.g., sip.telnyx.com
  port: number              // typically 5060 or 5061 for TLS
  transport: 'udp' | 'tcp' | 'tls'
  username: string
  password: string
  did: string               // the phone number
}
```

**Key functions:**
- `createTrunkClient(config: TrunkConfig): TrunkClient`
- `trunkClient.register(): Promise<void>`
- `trunkClient.onInvite(callback: (msg: SIPMessage) => void)` — incoming calls from outside
- Digest auth: `computeDigestResponse(realm, nonce, username, password, method, uri)`

### 7.2 Inbound Call Handling

**Goal:** When a call arrives from the trunk, route it into the flow runtime.

**Details:**
- The trunk delivers an INVITE. Answer it with 200 OK (including SDP).
- Create a CallSession wrapping this dialog.
- Route to the configured main extension (e.g., 100).
- The caller interacts with the flow (hears menus, presses digits, etc.).

---

## Phase 8 — UI Server & Live Connection ✅ COMPLETE

**Implemented files:**
- `src/api/server.ts` (366 LOC) — REST API + WebSocket server with CORS
- `src/api/events.ts` (78 LOC) — Event bus for broadcasting call/registration events
- Tests: `test/api.test.ts`

### 8.1 HTTP API ✅

**Goal:** Serve the Switchboard UI and provide an API for configuration management.

**Details:**
- Bun has built-in HTTP serving via `Bun.serve()`.
- Serve the built UI static files.
- API endpoints:

| Method | Path | Description |
|---|---|---|
| GET | `/api/extensions` | List all extensions |
| PUT | `/api/extensions` | Replace entire config |
| GET | `/api/extensions/:number` | Get one extension |
| PUT | `/api/extensions/:number` | Update one extension |
| GET | `/api/registrations` | List registered phones |
| GET | `/api/calls` | List active calls |
| POST | `/api/calls/:id/hangup` | Force-hangup a call |
| GET | `/api/trunk/status` | Trunk registration status |

### 8.2 WebSocket Live Updates ✅

**Goal:** Push live call state to the UI so artists can see what's happening.

**Details:**
- WebSocket endpoint at `/ws`.
- Events pushed to the UI:
  - `registration` — phone registered/unregistered
  - `call:start` — new call started, includes extension and caller info
  - `call:action` — the flow runtime entered a new action node (highlight in UI)
  - `call:dtmf` — a digit was pressed
  - `call:end` — call ended
  - `trunk:status` — trunk connection state changed
- This enables a live monitoring view in the UI where artists can watch calls traverse their flows in real time.

---

## Phase 9 — Polish & Artist Experience 🟨 PARTIAL

### 9.1 Hot Reload 🟨 PARTIAL

- ✅ API-based config reload works (PUT /api/extensions triggers reload)
- ❌ File-watching not implemented
- Watch the config file for changes. When the UI saves a new config, reload extension definitions without dropping active calls.
- New calls use the new config; existing calls continue with their original flow.

### 9.2 Audio Manager ❌ NOT STARTED

- UI panel for uploading and managing audio files.
- Audio file browser in the `playAudio` property editor.
- Preview playback in the browser.

### 9.3 Call Simulator ❌ NOT STARTED

- A "test call" mode in the UI that walks through a flow visually, simulating DTMF input, without needing a real phone.
- Useful for debugging flows before connecting hardware.

### 9.4 Logging & Debug View 🟨 PARTIAL

- ✅ SIP_DEBUG and MEDIA_DEBUG env vars for verbose logging
- ❌ Structured logging, debug panel in UI, live node highlighting not implemented
- Structured logging of all SIP messages, RTP stats, and flow execution.
- A debug panel in the UI showing raw SIP traffic (filterable).
- Highlight nodes in the flow canvas as they execute during a live call.

---

## Dependency Summary

| Dependency | Purpose | Required? |
|---|---|---|
| **Bun** | Runtime, UDP sockets, HTTP server, WebSocket | Yes |
| **TypeScript** | Type safety | Yes |
| **React + Vite** | UI framework and bundler | Yes (for UI) |
| **ffmpeg** | Audio file decoding (mp3/wav → PCM) | Yes (system binary) |
| **osc-min** or **osc-js** | OSC message encoding | Optional (can implement manually) |
| **espeak-ng** or **piper** | Local TTS | Optional |

No heavy frameworks. No Overkill.

---

## Suggested Build Order

| Step | Phase | Status | What You Get |
|---|---|---|---|
| 1 | 1.1–1.3 | ✅ DONE | SIP parser, UDP transport, registrar — phones can register |
| 2 | 1.4–1.5 | ✅ DONE | Call routing — phones can call each other |
| 3 | 2.1–2.2 | ✅ DONE | RTP handling, SDP parsing — audio flows between phones |
| 4 | 2.3–2.4 | ✅ DONE | Audio playback, DTMF detection — can play files and read keypresses |
| 5 | 3.1–3.4 | ✅ DONE | Flow runtime — extensions execute action sequences from config |
| 6 | 4.1 | ✅ DONE | OSC sending — can trigger installations |
| 7 | 5.1 | ❌ TODO | Audio bridge — caller hears external audio sources |
| 8 | 2.5 | ✅ DONE | TTS — text can be spoken to callers |
| 9 | 6.1–6.2 | ✅ DONE | OpenAI Realtime bridge — AI voice on a phone line |
| 10 | 7.1–7.2 | ❌ TODO | SIP trunk — reachable from the outside world |
| 11 | 8.1–8.2 | ✅ DONE | UI API and live updates |
| 12 | 9.x | 🟨 PARTIAL | Polish, hot reload, simulator, monitoring |
| — | Unplanned | ✅ DONE | UI flow editor, test suite, onHangup hooks |

**Progress: Steps 1–6 and 11 complete. Steps 7–10 and 12 remain.**

Steps 1–5 give you a working local phone system with scripted flows. That alone is enough for an exhibition with physical phones on a LAN. Steps 6–10 add the creative and connectivity features. Steps 11–12 make it a pleasure to use.

---

## File Structure

```
switchboard/
├── src/
│   ├── sip/
│   │   ├── parser.ts          # SIP message parser/serializer
│   │   ├── transport.ts       # UDP/TCP transport
│   │   ├── registrar.ts       # Registration tracking
│   │   ├── dialog.ts          # Dialog & transaction state
│   │   ├── router.ts          # Call routing logic
│   │   └── trunk.ts           # SIP trunk client
│   ├── media/
│   │   ├── rtp.ts             # RTP packet handling
│   │   ├── sdp.ts             # SDP parser/generator
│   │   ├── dtmf.ts            # DTMF detection
│   │   ├── audio.ts           # Audio file loading, PCM/µ-law conversion
│   │   ├── tts.ts             # Text-to-speech integration
│   │   └── bridge.ts          # Audio bridging (RTP relay, WebSocket)
│   ├── runtime/
│   │   ├── config.ts          # Configuration loader
│   │   ├── session.ts         # CallSession implementation
│   │   ├── executor.ts        # Action executor
│   │   └── extensions.ts      # Extension registry
│   ├── integrations/
│   │   ├── osc.ts             # OSC client
│   │   └── openai-realtime.ts # OpenAI Realtime API bridge
│   ├── api/
│   │   ├── http.ts            # REST API
│   │   └── ws.ts              # WebSocket live updates
│   └── index.ts               # Entry point
├── ui/                         # React app (Vite)
│   ├── src/
│   │   ├── App.tsx
│   │   ├── components/
│   │   │   ├── FlowEditor.tsx
│   │   │   ├── FlowNode.tsx
│   │   │   ├── PropertiesPanel.tsx
│   │   │   ├── ExtensionSidebar.tsx
│   │   │   └── LiveMonitor.tsx
│   │   └── ...
│   └── ...
├── audio/                      # Audio files used by extensions
├── config/
│   └── extensions.json         # Extension configuration
├── package.json
├── tsconfig.json
└── README.md
```

---

## Implemented Outside Original Plan

These features were built but were not part of the original plan:

### Visual Flow Editor UI
- `ui/src/App.tsx` — Full drag-drop visual flow editor with:
  - Extension sidebar (add/delete/rename extensions)
  - Center canvas with draggable flow nodes and connections
  - Right-side property panel for editing selected node
  - Node types: playAudio, playTTS, menu, apiCall, oscSend, audioBridge, realtimeAI, transfer, hangup
  - Each node type has a distinct color
- `ui/src/api.ts` — API client with `serverToUI()` / `uiToServer()` format conversion between flat action arrays and UI node graph
- `ui/src/styles.css` — Complete styling with Space Mono + Outfit fonts
- Built UI served from `public/` directory by the HTTP server

### onHangup Extension Hooks
- Extensions support an `onHangup` array of actions that execute when a call ends
- Used for cleanup actions like sending OSC messages on hangup

### Comprehensive Test Suite (8 files)
- `test/parser.test.ts` — SIP message parsing round-trip
- `test/rtp.test.ts` — RTP packet parsing/serialization
- `test/sdp.test.ts` — SDP parsing and codec negotiation
- `test/media.test.ts` — Audio codec conversions, DTMF
- `test/config.test.ts` — Config loading (14 tests)
- `test/executor.test.ts` — Flow action execution (18 tests)
- `test/osc.test.ts` — OSC message encoding (12 tests)
- `test/api.test.ts` — API endpoint tests

### Environment Variable Debug Flags
- `SIP_DEBUG=1` — Log all SIP messages
- `MEDIA_DEBUG=1` — Log RTP packet details

### Entry Point & Startup
- `src/index.ts` (143 LOC) — Bootstraps SIP transport, registrar, dialog manager, router, API server, loads flow config from `FLOW_CONFIG` env var

---

## Known Issues / Future Tuning

### Audio playback speed
The RTP streaming in `streamAudioToRTP()` uses `setTimeout(sendNextPacket, 20)` for 20ms packet pacing, but `setTimeout` is not precise — it can drift, and cumulative scheduling jitter causes audio to play slightly slow. Investigate:
- Using a high-resolution timer (`Bun.nanoseconds()` or `performance.now()`) with drift compensation instead of fixed 20ms setTimeout
- Calculating the expected send time for each packet relative to stream start, and adjusting the next timeout to compensate for elapsed drift
- Whether Bun's `setTimeout` has better precision than Node's, or if `setInterval` behaves differently

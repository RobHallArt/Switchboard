# Switchboard

A lightweight SIP server and visual flow editor for creating interactive telephone experiences, designed for artists and art installations.

Switchboard lets you build call flows visually — play audio, speak text, offer menus, trigger OSC messages, or connect callers to an AI voice agent — all from a browser-based editor. Plug in SIP phones on a local network and you have an interactive phone system with no code required.

## Requirements

- [Bun](https://bun.sh) (v1.0+)
- [ffmpeg](https://ffmpeg.org) (for audio file decoding and TTS)
- SIP phones or softphones on the same network

## Quick Start

```bash
# Install dependencies
bun install
cd ui && bun install && cd ..

# Build the UI
bun run build:ui

# Start the server
bun run start
```

The server starts on:
- **SIP**: UDP port 5060
- **Web UI / API**: HTTP port 8080

Open `http://localhost:8080` in your browser to access the flow editor.

## Configuring SIP Phones

Point your SIP phones at the server with these settings:

| Setting   | Value                        |
|-----------|------------------------------|
| Server    | Your machine's local IP      |
| Port      | 5060                         |
| Username  | Any number (200, 201, etc.)  |
| Password  | Leave empty                  |
| Transport | UDP                          |

No authentication is required — this is designed for trusted local networks.

## Environment Variables

Create a `.env` file in the project root:

```
OPENAI_API_KEY=sk-proj-your-key-here
```

| Variable | Default | Description |
|----------|---------|-------------|
| `SIP_PORT` | `5060` | SIP listen port (UDP) |
| `API_PORT` | `8080` | HTTP/WebSocket server port |
| `FLOW_CONFIG` | `./config/extensions.json` | Path to flow config file |
| `OPENAI_API_KEY` | — | Required for Realtime AI and OpenAI TTS |
| `TTS_MODEL` | `tts-1` | OpenAI TTS model (`tts-1` or `tts-1-hd`) |
| `SIP_DEBUG` | `0` | Set to `1` to log all SIP messages |
| `MEDIA_DEBUG` | `0` | Set to `1` to log RTP packet details |

The `.env` file is loaded automatically by `bun run start` and `bun run dev`.

## OpenAI Setup

The **Realtime AI** and **Text to Speech** features use the OpenAI API.

1. Get an API key from [platform.openai.com/api-keys](https://platform.openai.com/api-keys)
2. Add it to your `.env` file:
   ```
   OPENAI_API_KEY=sk-proj-your-key-here
   ```
3. Restart the server

**Without an API key:** TTS falls back to the system voice (macOS `say` / Linux `espeak-ng`). Realtime AI nodes will log an error and be skipped.

## Scripts

| Command | Description |
|---------|-------------|
| `bun run start` | Start the server |
| `bun run dev` | Start with auto-reload on file changes |
| `bun run dev:ui` | Start the Vite dev server for UI development |
| `bun run build:ui` | Build the UI to `public/` |
| `bun test` | Run all tests |

## Flow Actions

These are the building blocks for call flows:

| Action | Description |
|--------|-------------|
| **Play Audio** | Play a .wav or .mp3 file |
| **Text to Speech** | Speak text aloud (OpenAI or system voice) |
| **Menu** | Offer numbered options, branch on keypress |
| **API Call** | Fetch data from a URL |
| **OSC Send** | Send an OSC message to external software |
| **Realtime AI** | Live AI voice conversation (OpenAI Realtime API) |
| **Transfer** | Forward to another extension or phone |
| **Hang Up** | End the call |

### Realtime AI Tools

The Realtime AI node supports **tools** — actions the AI can trigger during a conversation. For example, you could give the AI a "turn on light" tool backed by an OSC message, and when the caller asks "turn on the light", the AI sends the OSC.

Each tool has:
- **Name & description** — what the AI sees
- **Parameters** — JSON Schema for arguments the AI can pass
- **Action** — the Switchboard action to execute (OSC Send, API Call, Transfer, or Hang Up)

Use `{tool.paramName}` in action fields to insert arguments from the AI.

## Project Structure

```
src/
├── sip/           # SIP protocol (parser, transport, registrar, dialog, router)
├── media/         # Media engine (RTP, SDP, G.711 codecs, DTMF, TTS)
├── call/          # Flow runtime (config, session, executor)
├── osc/           # OSC client
├── integrations/  # OpenAI Realtime API bridge
├── api/           # HTTP + WebSocket server
└── index.ts       # Entry point

ui/src/            # React flow editor (Vite)
test/              # Test suite
config/            # Extension config (JSON)
audio/             # Audio files
```

## License

MIT

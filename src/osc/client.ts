// OSC Client — Open Sound Control message encoding + UDP sending
// Implements OSC 1.0 binary format (no external dependencies)

// ─── Types ──────────────────────────────────────────────────────────────────

export type OSCArgument = number | string | Buffer | boolean;

export interface OSCMessage {
  address: string;
  args: OSCArgument[];
}

// ─── Binary Encoding ────────────────────────────────────────────────────────

/**
 * Pad a length to the next 4-byte boundary.
 */
function padTo4(len: number): number {
  return (len + 3) & ~3;
}

/**
 * Encode a null-terminated, 4-byte-aligned OSC string.
 */
function encodeOSCString(str: string): Buffer {
  const bytes = Buffer.from(str, "utf-8");
  // +1 for null terminator, then pad to 4-byte boundary
  const padded = padTo4(bytes.length + 1);
  const buf = Buffer.alloc(padded);
  bytes.copy(buf);
  // Remaining bytes are already zero (null padding)
  return buf;
}

/**
 * Encode a 32-bit big-endian integer.
 */
function encodeInt32(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeInt32BE(value, 0);
  return buf;
}

/**
 * Encode a 32-bit big-endian float.
 */
function encodeFloat32(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeFloatBE(value, 0);
  return buf;
}

/**
 * Encode an OSC blob (length-prefixed, 4-byte-aligned binary data).
 */
function encodeBlob(data: Buffer): Buffer {
  const padded = padTo4(data.length);
  const buf = Buffer.alloc(4 + padded);
  buf.writeInt32BE(data.length, 0);
  data.copy(buf, 4);
  return buf;
}

/**
 * Determine the OSC type tag for a JavaScript value.
 */
function typeTag(arg: OSCArgument): string {
  if (typeof arg === "number") {
    return Number.isInteger(arg) ? "i" : "f";
  }
  if (typeof arg === "string") return "s";
  if (typeof arg === "boolean") return arg ? "T" : "F";
  if (Buffer.isBuffer(arg)) return "b";
  return "s"; // fallback: coerce to string
}

/**
 * Encode a single OSC argument to binary.
 */
function encodeArg(arg: OSCArgument, tag: string): Buffer {
  switch (tag) {
    case "i": return encodeInt32(arg as number);
    case "f": return encodeFloat32(arg as number);
    case "s": return encodeOSCString(String(arg));
    case "b": return encodeBlob(arg as Buffer);
    case "T": // True — no data bytes
    case "F": // False — no data bytes
      return Buffer.alloc(0);
    default: return encodeOSCString(String(arg));
  }
}

/**
 * Encode a complete OSC message to a binary buffer.
 */
export function encodeOSCMessage(msg: OSCMessage): Buffer {
  // 1. Address pattern
  const addressBuf = encodeOSCString(msg.address);

  // 2. Type tag string: "," + type chars
  const tags = msg.args.map(typeTag);
  const typeTagStr = "," + tags.join("");
  const typeTagBuf = encodeOSCString(typeTagStr);

  // 3. Argument data
  const argBufs: Buffer[] = [];
  for (let i = 0; i < msg.args.length; i++) {
    argBufs.push(encodeArg(msg.args[i], tags[i]));
  }

  return Buffer.concat([addressBuf, typeTagBuf, ...argBufs]);
}

// ─── UDP Sending ────────────────────────────────────────────────────────────

// Lazy-initialized shared socket for fire-and-forget OSC sends
let sharedSocket: ReturnType<typeof Bun.udpSocket> extends Promise<infer T> ? T : never;
let socketReady: Promise<void> | null = null;

async function getSocket() {
  if (!socketReady) {
    socketReady = (async () => {
      sharedSocket = await Bun.udpSocket({
        port: 0, // ephemeral port
        socket: { data() {} },
      });
    })();
  }
  await socketReady;
  return sharedSocket;
}

/**
 * Send an OSC message over UDP. Fire-and-forget.
 */
export async function sendOSC(
  host: string,
  port: number,
  address: string,
  args: OSCArgument[] = []
): Promise<void> {
  const msg = encodeOSCMessage({ address, args });
  const socket = await getSocket();
  socket.send(msg, port, host);
  console.log(`[osc] → ${host}:${port} ${address} [${args.map(a => typeof a === "number" ? a : `"${a}"`).join(", ")}]`);
}

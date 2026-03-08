// RTP Packet Parsing, Serialization & UDP Session Management
// Handles Real-time Transport Protocol for media streams

const DEBUG = process.env.MEDIA_DEBUG === "1";

// ─── Types ──────────────────────────────────────────────────────────────────

export interface RTPPacket {
  version: number;
  padding: boolean;
  extension: boolean;
  marker: boolean;
  payloadType: number;
  sequenceNumber: number;
  timestamp: number;
  ssrc: number;
  payload: Buffer;
}

export type RTPPacketHandler = (packet: RTPPacket, remote: { address: string; port: number }) => void;

export interface RTPSession {
  localPort: number;
  send(packet: RTPPacket, address: string, port: number): void;
  onPacket(handler: RTPPacketHandler): void;
  close(): void;
}

// ─── Packet Parsing ─────────────────────────────────────────────────────────

/**
 * Parse an RTP packet from raw bytes.
 *
 * Header layout (12+ bytes):
 *   byte 0:    V(2) | P(1) | X(1) | CC(4)
 *   byte 1:    M(1) | PT(7)
 *   bytes 2-3: sequence number (uint16 BE)
 *   bytes 4-7: timestamp (uint32 BE)
 *   bytes 8-11: SSRC (uint32 BE)
 *   bytes 12+: CSRC list (4 bytes each), then extension header, then payload
 */
export function parseRTPPacket(data: Buffer): RTPPacket {
  if (data.length < 12) {
    throw new Error(`RTP packet too short: ${data.length} bytes (need >= 12)`);
  }

  const version = (data[0] >> 6) & 0x03;
  const padding = ((data[0] >> 5) & 0x01) !== 0;
  const extension = ((data[0] >> 4) & 0x01) !== 0;
  const csrcCount = data[0] & 0x0f;
  const marker = ((data[1] >> 7) & 0x01) !== 0;
  const payloadType = data[1] & 0x7f;
  const sequenceNumber = data.readUInt16BE(2);
  const timestamp = data.readUInt32BE(4);
  const ssrc = data.readUInt32BE(8);

  // Skip CSRC list
  let offset = 12 + csrcCount * 4;

  // Skip extension header if present
  if (extension && offset + 4 <= data.length) {
    // Extension header: 2-byte profile, 2-byte length (in 32-bit words)
    const extLength = data.readUInt16BE(offset + 2);
    offset += 4 + extLength * 4;
  }

  const payload = data.subarray(offset);

  return {
    version,
    padding,
    extension,
    marker,
    payloadType,
    sequenceNumber,
    timestamp,
    ssrc,
    payload,
  };
}

// ─── Packet Serialization ───────────────────────────────────────────────────

/**
 * Serialize an RTP packet to raw bytes.
 */
export function serializeRTPPacket(packet: RTPPacket): Buffer {
  const header = Buffer.alloc(12);

  // Byte 0: V=2, P, X, CC=0
  header[0] =
    ((packet.version & 0x03) << 6) |
    (packet.padding ? 0x20 : 0) |
    (packet.extension ? 0x10 : 0);

  // Byte 1: M, PT
  header[1] = (packet.marker ? 0x80 : 0) | (packet.payloadType & 0x7f);

  // Bytes 2-3: sequence number
  header.writeUInt16BE(packet.sequenceNumber & 0xffff, 2);

  // Bytes 4-7: timestamp
  header.writeUInt32BE(packet.timestamp >>> 0, 4);

  // Bytes 8-11: SSRC
  header.writeUInt32BE(packet.ssrc >>> 0, 8);

  return Buffer.concat([header, packet.payload]);
}

// ─── Port Pool ──────────────────────────────────────────────────────────────

const PORT_MIN = 10000;
const PORT_MAX = 20000;
const allocatedPorts = new Set<number>();

/**
 * Allocate an even-numbered port for RTP (RTP convention: even port for RTP, odd for RTCP).
 */
export function allocatePort(): number {
  for (let port = PORT_MIN; port <= PORT_MAX; port += 2) {
    if (!allocatedPorts.has(port)) {
      allocatedPorts.add(port);
      if (DEBUG) console.log(`[rtp] Allocated port ${port}`);
      return port;
    }
  }
  throw new Error("No available RTP ports in pool");
}

/**
 * Release a previously allocated port back to the pool.
 */
export function releasePort(port: number): void {
  allocatedPorts.delete(port);
  if (DEBUG) console.log(`[rtp] Released port ${port}`);
}

/**
 * Get the number of currently allocated ports (for testing).
 */
export function allocatedPortCount(): number {
  return allocatedPorts.size;
}

/**
 * Clear all allocated ports (for testing cleanup).
 */
export function resetPortPool(): void {
  allocatedPorts.clear();
}

// ─── RTP Session ────────────────────────────────────────────────────────────

/**
 * Create an RTP session: allocates a port, opens a UDP socket,
 * dispatches incoming packets to registered handlers.
 */
export async function createRTPSession(): Promise<RTPSession> {
  const localPort = allocatePort();
  const handlers: RTPPacketHandler[] = [];

  const socket = await Bun.udpSocket({
    port: localPort,
    hostname: "0.0.0.0",

    socket: {
      data(_socket, buf, remotePort, remoteAddress) {
        try {
          const packet = parseRTPPacket(Buffer.from(buf));
          const remote = { address: remoteAddress, port: remotePort };

          if (DEBUG) {
            console.log(
              `[rtp] ← RECV from ${remote.address}:${remote.port} PT=${packet.payloadType} seq=${packet.sequenceNumber} ts=${packet.timestamp} len=${packet.payload.length}`
            );
          }

          for (const handler of handlers) {
            handler(packet, remote);
          }
        } catch (err) {
          if (DEBUG) {
            console.error(`[rtp] Failed to parse RTP packet:`, err);
          }
        }
      },
    },
  });

  const session: RTPSession = {
    localPort,

    send(packet: RTPPacket, address: string, port: number) {
      const data = serializeRTPPacket(packet);
      if (DEBUG) {
        console.log(
          `[rtp] → SEND to ${address}:${port} PT=${packet.payloadType} seq=${packet.sequenceNumber} ts=${packet.timestamp} len=${packet.payload.length}`
        );
      }
      socket.send(data, port, address);
    },

    onPacket(handler: RTPPacketHandler) {
      handlers.push(handler);
    },

    close() {
      socket.close();
      releasePort(localPort);
      if (DEBUG) console.log(`[rtp] Session closed on port ${localPort}`);
    },
  };

  return session;
}

// SIP UDP Transport Layer
// Wraps Bun.udpSocket for sending/receiving SIP messages

import { parseSIPMessage, serializeSIPMessage, type SIPMessage } from "./parser";
import { networkInterfaces } from "os";

const DEBUG = process.env.SIP_DEBUG === "1";

export interface RemoteInfo {
  address: string;
  port: number;
}

export type MessageHandler = (msg: SIPMessage, remote: RemoteInfo) => void;

export interface Transport {
  send(msg: SIPMessage, remote: RemoteInfo): void;
  sendRaw(data: Buffer, remote: RemoteInfo): void;
  onMessage(handler: MessageHandler): void;
  close(): void;
  address: string;
  port: number;
}

export interface TransportOptions {
  port?: number;
  address?: string;
}

export async function createTransport(
  options: TransportOptions = {}
): Promise<Transport> {
  const port = options.port ?? 5060;
  const address = options.address ?? "0.0.0.0";

  const handlers: MessageHandler[] = [];

  const socket = await Bun.udpSocket({
    port,
    hostname: address,

    socket: {
      data(socket, buf, remotePort, remoteAddress) {
        const remote: RemoteInfo = { address: remoteAddress, port: remotePort };

        if (DEBUG) {
          console.log(
            `\n←── RECV from ${remote.address}:${remote.port} (${buf.length} bytes) ──`
          );
          console.log(buf.toString("utf-8"));
          console.log("──────────────────────────────────────────────────");
        }

        // Skip CRLF keepalive packets and empty data (RFC 5626 §4.4.1)
        const text = buf.toString("utf-8");
        if (!text.trim()) {
          if (DEBUG) {
            console.log("[transport] Keepalive packet (empty), ignoring");
          }
          return;
        }

        try {
          const msg = parseSIPMessage(buf);
          for (const handler of handlers) {
            handler(msg, remote);
          }
        } catch (err) {
          if (DEBUG) {
            console.error(
              `[transport] Failed to parse SIP message from ${remote.address}:${remote.port}:`,
              err
            );
            console.error("Raw data:", text);
          }
        }
      },
    },
  });

  const transport: Transport = {
    address,
    port,

    send(msg: SIPMessage, remote: RemoteInfo) {
      const data = serializeSIPMessage(msg);
      if (DEBUG) {
        console.log(
          `\n──▸ SEND to ${remote.address}:${remote.port} (${data.length} bytes) ──`
        );
        console.log(data.toString("utf-8"));
        console.log("──────────────────────────────────────────────────");
      }
      socket.send(data, remote.port, remote.address);
    },

    sendRaw(data: Buffer, remote: RemoteInfo) {
      if (DEBUG) {
        console.log(
          `\n──▸ SEND RAW to ${remote.address}:${remote.port} (${data.length} bytes) ──`
        );
        console.log(data.toString("utf-8"));
        console.log("──────────────────────────────────────────────────");
      }
      socket.send(data, remote.port, remote.address);
    },

    onMessage(handler: MessageHandler) {
      handlers.push(handler);
    },

    close() {
      socket.close();
    },
  };

  return transport;
}

/**
 * Get the server's LAN IP address by scanning network interfaces.
 * Returns the first non-internal IPv4 address found.
 */
export function getLocalIP(): string {
  const interfaces = networkInterfaces();
  for (const name of Object.keys(interfaces)) {
    const addrs = interfaces[name];
    if (!addrs) continue;
    for (const addr of addrs) {
      if (addr.family === "IPv4" && !addr.internal) {
        return addr.address;
      }
    }
  }
  return "127.0.0.1";
}

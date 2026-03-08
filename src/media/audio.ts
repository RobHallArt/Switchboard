// µ-law Audio Encoding, File Loading & RTP Streaming
// ITU G.711 µ-law codec + ffmpeg-based file loading + packetized RTP output

import type { RTPSession } from "./rtp";

// ─── µ-law Constants ────────────────────────────────────────────────────────

const ULAW_BIAS = 0x84; // 132
const ULAW_MAX = 0x7fff; // 32767 (max positive 16-bit PCM)

// Segment lookup table for µ-law encoding
const SEGMENT_TABLE = [0, 0, 1, 1, 2, 2, 2, 2, 3, 3, 3, 3, 3, 3, 3, 3,
  4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4, 4,
  5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
  5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5, 5,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6, 6,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7,
  7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7, 7];

// ─── µ-law Encoding (ITU G.711) ────────────────────────────────────────────

/**
 * Encode a single 16-bit signed PCM sample to 8-bit µ-law.
 */
export function pcmToUlaw(sample: number): number {
  // Clamp to 16-bit range
  if (sample > 32767) sample = 32767;
  if (sample < -32768) sample = -32768;

  // Determine sign
  let sign = 0;
  if (sample < 0) {
    sign = 0x80;
    sample = -sample;
  }

  // Add bias
  sample += ULAW_BIAS;
  if (sample > ULAW_MAX) sample = ULAW_MAX;

  // Find segment via lookup table
  const segment = SEGMENT_TABLE[(sample >> 7) & 0xff];

  // Combine sign, segment, and quantized mantissa, then complement
  const uval = (sign | (segment << 4) | ((sample >> (segment + 3)) & 0x0f)) ^ 0xff;

  return uval;
}

/**
 * Decode a single 8-bit µ-law sample to 16-bit signed PCM.
 */
export function ulawToPcm(ulaw: number): number {
  // Complement
  ulaw = ~ulaw & 0xff;

  const sign = ulaw & 0x80;
  const segment = (ulaw >> 4) & 0x07;
  let value = ((ulaw & 0x0f) << 3) + ULAW_BIAS;

  value <<= segment;

  return sign ? (ULAW_BIAS - value) : (value - ULAW_BIAS);
}

// ─── A-law Encoding (ITU G.711) ─────────────────────────────────────────────

/**
 * Encode a single 16-bit signed PCM sample to 8-bit A-law.
 */
export function pcmToAlaw(sample: number): number {
  // Clamp to 16-bit range
  if (sample > 32767) sample = 32767;
  if (sample < -32768) sample = -32768;

  let sign = 0;
  if (sample < 0) {
    sign = 0x80;
    sample = -sample;
  }

  if (sample > 32635) sample = 32635;

  let exponent = 7;
  let expMask = 0x4000;
  for (; exponent > 0; exponent--, expMask >>= 1) {
    if (sample >= expMask) break;
  }

  const mantissa = (sample >> (exponent === 0 ? 4 : exponent + 3)) & 0x0f;
  const aval = sign | (exponent << 4) | mantissa;

  return aval ^ 0xD5; // Toggle even bits
}

/**
 * Decode a single 8-bit A-law sample to 16-bit signed PCM.
 */
export function alawToPcm(alaw: number): number {
  alaw ^= 0xD5; // Toggle even bits

  const sign = alaw & 0x80;
  const exponent = (alaw >> 4) & 0x07;
  const mantissa = alaw & 0x0f;

  let value: number;
  if (exponent === 0) {
    value = (mantissa << 4) + 8;
  } else {
    value = ((mantissa << 4) + 0x108) << (exponent - 1);
  }

  return sign ? -value : value;
}

// ─── Bulk Conversion ────────────────────────────────────────────────────────

/**
 * Convert a buffer of 16-bit signed PCM samples to 8-bit µ-law.
 */
export function pcmBufferToUlaw(pcm: Int16Array): Uint8Array {
  const ulaw = new Uint8Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    ulaw[i] = pcmToUlaw(pcm[i]);
  }
  return ulaw;
}

/**
 * Convert a buffer of 8-bit µ-law samples to 16-bit signed PCM.
 */
export function ulawBufferToPcm(ulaw: Uint8Array): Int16Array {
  const pcm = new Int16Array(ulaw.length);
  for (let i = 0; i < ulaw.length; i++) {
    pcm[i] = ulawToPcm(ulaw[i]);
  }
  return pcm;
}

/**
 * Convert a buffer of 16-bit signed PCM samples to 8-bit A-law.
 */
export function pcmBufferToAlaw(pcm: Int16Array): Uint8Array {
  const alaw = new Uint8Array(pcm.length);
  for (let i = 0; i < pcm.length; i++) {
    alaw[i] = pcmToAlaw(pcm[i]);
  }
  return alaw;
}

/**
 * Encode PCM to the appropriate G.711 codec based on RTP payload type.
 * PT 0 = µ-law (PCMU), PT 8 = A-law (PCMA).
 */
export function pcmBufferToG711(pcm: Int16Array, payloadType: number): Uint8Array {
  return payloadType === 8 ? pcmBufferToAlaw(pcm) : pcmBufferToUlaw(pcm);
}

// ─── Audio File Loading ─────────────────────────────────────────────────────

/**
 * Load an audio file and convert it to raw 8kHz mono 16-bit PCM using ffmpeg.
 * Returns an Int16Array of PCM samples.
 */
export async function loadAudioFile(path: string): Promise<Int16Array> {
  const proc = Bun.spawn(
    ["ffmpeg", "-i", path, "-f", "s16le", "-ar", "8000", "-ac", "1", "pipe:1"],
    { stdout: "pipe", stderr: "pipe" }
  );

  const output = await new Response(proc.stdout).arrayBuffer();
  const exitCode = await proc.exited;

  if (exitCode !== 0) {
    const stderr = await new Response(proc.stderr).text();
    throw new Error(`ffmpeg failed (exit ${exitCode}): ${stderr}`);
  }

  // Raw s16le: 2 bytes per sample, little-endian
  return new Int16Array(output);
}

// ─── RTP Streaming ──────────────────────────────────────────────────────────

/**
 * Stream PCM audio data over RTP as µ-law packets.
 *
 * Sends 160-byte payloads (20ms at 8kHz) with proper RTP sequencing.
 * Sets marker bit on the first packet. Returns a promise that resolves
 * when playback completes.
 */
export function streamAudioToRTP(
  pcmData: Int16Array,
  session: RTPSession,
  dest: { address: string; port: number },
  payloadType: number = 0,
  signal?: { aborted: boolean }
): Promise<void> {
  return new Promise((resolve) => {
    const SAMPLES_PER_PACKET = 160; // 20ms at 8kHz
    const ssrc = (Math.random() * 0xffffffff) >>> 0;
    let sequenceNumber = (Math.random() * 0xffff) >>> 0;
    let timestamp = (Math.random() * 0xffffffff) >>> 0;
    let offset = 0;
    let firstPacket = true;

    function sendNextPacket() {
      if (signal?.aborted) { resolve(); return; }
      if (offset >= pcmData.length) {
        resolve();
        return;
      }

      // Extract up to 160 samples
      const end = Math.min(offset + SAMPLES_PER_PACKET, pcmData.length);
      const chunk = pcmData.subarray(offset, end);

      // Convert PCM to G.711 (µ-law for PT 0, A-law for PT 8)
      const ulawPayload = pcmBufferToG711(chunk, payloadType);

      const packet = {
        version: 2,
        padding: false,
        extension: false,
        marker: firstPacket,
        payloadType,
        sequenceNumber: sequenceNumber & 0xffff,
        timestamp: timestamp >>> 0,
        ssrc,
        payload: Buffer.from(ulawPayload),
      };

      session.send(packet, dest.address, dest.port);

      firstPacket = false;
      sequenceNumber = (sequenceNumber + 1) & 0xffff;
      timestamp = (timestamp + SAMPLES_PER_PACKET) >>> 0;
      offset += SAMPLES_PER_PACKET;

      // Schedule next packet in 20ms
      setTimeout(sendNextPacket, 20);
    }

    sendNextPacket();
  });
}
